'use strict';
/* Real Google + GitHub sign-in for the desktop app.
   Google: OAuth 2.0 for installed apps with PKCE and a loopback redirect.
   The system browser opens Google's sign-in page; Google redirects back
   to http://localhost:<port>, we exchange the code for tokens and fetch
   the user's profile. Client config comes from src/google-oauth.json
   (written by CI from secrets) or VERTEX_GOOGLE_CLIENT_ID/SECRET env vars.
   GitHub: direct OAuth via src/github-oauth.js (no device code).

   Login must never hang silently: every fetch and the browser-open are
   bounded by timeouts, the pending login is cancellable through
   cancelLogin() (auth:cancel IPC / V.auth.cancel()), a new attempt
   supersedes a stuck previous one, and failures carry specific messages
   (not configured / cancelled / timed out / browser could not open)
   instead of a generic "Login failed". */
const http = require('http');
const { listenLoopback } = require('./loopback');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  githubAuthorize,
  fetchJsonWithTimeout,
  openExternalChecked,
  authError,
  cancelledError,
} = require('./github-oauth');

const DEFAULT_WAIT_TIMEOUT_MS = 90 * 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 15 * 1000;
const DEFAULT_OPEN_TIMEOUT_MS = 10 * 1000;

function googleConfig() {
  const envId = (process.env.VERTEX_GOOGLE_CLIENT_ID || '').trim();
  if (envId) {
    return {
      clientId: envId,
      clientSecret: (process.env.VERTEX_GOOGLE_CLIENT_SECRET || '').trim(),
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'google-oauth.json'), 'utf8'));
    const c = raw.installed || raw.web || {};
    return {
      clientId: String(c.client_id || '').trim(),
      clientSecret: String(c.client_secret || '').trim(),
    };
  } catch {
    return { clientId: '', clientSecret: '' };
  }
}

/* Dedicated Google MCP OAuth client (optional but recommended).
   Vertex Google sign-in only asks openid/email/profile, while the
   Google Workspace MCPs ask sensitive scopes (Gmail, Drive, ...).
   OAuth consent/verification is per Google Cloud project, so when
   both share one project the app sitting in "Testing" for the MCP
   scopes blocks sign-in for anyone not on the test-user list
   ("Access blocked: Vertex has not completed the Google
   verification process", Error 403: access_denied). Putting the MCP
   client in its own project lets sign-in be Published (no sensitive
   scopes = no verification needed) while MCP scopes go through
   test users / verification separately. Configured via
   VERTEX_GOOGLE_MCP_CLIENT_ID/SECRET env or mcp_client_id /
   mcp_client_secret in google-oauth.json (written by CI from the
   optional GitHub secrets of the same names). Falls back to the
   sign-in client until configured. See docs/google-verification.md. */
function googleMcpConfig() {
  const envId = (process.env.VERTEX_GOOGLE_MCP_CLIENT_ID || '').trim();
  if (envId) {
    return {
      clientId: envId,
      clientSecret: (process.env.VERTEX_GOOGLE_MCP_CLIENT_SECRET || '').trim(),
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'google-oauth.json'), 'utf8'));
    const c = raw.installed || raw.web || {};
    const id = String(c.mcp_client_id || '').trim();
    if (id) return { clientId: id, clientSecret: String(c.mcp_client_secret || '').trim() };
  } catch { /* fall back below */ }
  return googleConfig();
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* ---- pending-login registry: one login at a time, always cancellable ----
   A new attempt cancels the previous pending one, so retrying after a
   stuck/timed-out attempt (or switching Google <-> GitHub) always works
   instead of piling up loopback listeners and browser tabs. */
let pending = null; // { provider, controller, promise }

function beginPending(provider, externalSignal) {
  if (pending) {
    try { pending.controller.abort(); } catch { /* noop */ }
    pending = null;
  }
  const controller = new AbortController();
  const entry = { provider, controller, promise: null, detachExternal: null };
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else {
      const onAbort = () => { try { controller.abort(); } catch { /* noop */ } };
      externalSignal.addEventListener('abort', onAbort, { once: true });
      entry.detachExternal = () => externalSignal.removeEventListener('abort', onAbort);
    }
  }
  pending = entry;
  return entry;
}

function endPending(entry) {
  if (entry.detachExternal) { try { entry.detachExternal(); } catch { /* noop */ } }
  if (pending === entry) pending = null;
}

/* Cancel the pending Google or GitHub login, if any. Closes its loopback
   listener and rejects the waiting call with a clear cancelled error.
   Returns true when a login was actually pending. */
function cancelLogin() {
  if (!pending) return false;
  const entry = pending;
  pending = null;
  try { entry.controller.abort(); } catch { /* noop */ }
  return true;
}

function isLoginPending() { return !!pending; }

async function googleSignIn(openExternal, opts = {}) {
  const entry = beginPending('google', opts.signal || null);
  const signal = entry.controller.signal;
  try {
    return await googleSignInInner(openExternal, { ...opts, signal });
  } finally {
    endPending(entry);
  }
}

async function googleSignInInner(openExternal, opts = {}) {
  const label = 'Google sign-in';
  const {
    signal = null,
    fetchImpl = null,
    waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
    fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    openTimeoutMs = DEFAULT_OPEN_TIMEOUT_MS,
  } = opts;
  const config = opts.config || googleConfig();
  const clientId = String(config.clientId || '').trim();
  const clientSecret = String(config.clientSecret || '').trim();
  if (!clientId || !clientSecret) {
    // Empty CI secrets used to produce a config that failed only after
    // the browser round-trip (or looked like a hang). Fail fast, before
    // opening anything, and say exactly what is missing.
    throw authError('AUTH_NOT_CONFIGURED',
      `Google sign-in is not configured in this build of Vertex (missing OAuth client ${!clientId ? 'ID' : 'secret'}). Please update Vertex or use GitHub sign-in.`);
  }
  if (signal && signal.aborted) throw cancelledError(label);

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  const { code, redirectUri } = await new Promise((resolve, reject) => {
    let settled = false;
    let callbackClaimed = false;
    let port = null;
    let timer = null;

    const server = http.createServer((req, res) => {
      const done = (status, title, msg) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#09090B;color:#F4F4F5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div></body></html>`);
        } catch { /* browser already gone */ }
      };
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { done(404, 'Vertex', 'Waiting for Google sign-in…'); return; }
      const error = url.searchParams.get('error');
      const gotCode = url.searchParams.get('code');
      if (!error && !gotCode) { done(404, 'Vertex', 'Waiting for Google sign-in…'); return; }
      if (callbackClaimed) { done(200, 'Vertex', 'Sign-in already received. You can close this tab and return to the app.'); return; }
      callbackClaimed = true;
      if (error) {
        done(400, 'Sign-in cancelled', 'You can close this tab and return to Vertex.');
        finish(reject, error === 'access_denied'
          ? cancelledError(label)
          : new Error(`Google sign-in failed (${error}). Please try again.`));
        return;
      }
      if (url.searchParams.get('state') !== state) {
        done(400, 'Sign-in failed', 'Security check failed. Please try again from Vertex.');
        finish(reject, new Error('Google sign-in security check failed. Please try again.'));
        return;
      }
      done(200, 'Signed in to Vertex', 'You can close this tab and return to the app.');
      finish(resolve, { code: gotCode, redirectUri: `http://localhost:${port}` });
    });

    function finish(fn, val) {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
      try { server.close(); } catch { /* noop */ }
      fn(val);
    }
    function onAbort() { finish(reject, cancelledError(label)); }

    server.on('error', (err) => {
      finish(reject, authError('AUTH_LISTENER_FAILED',
        'Google sign-in could not start its local sign-in listener. Please try again.', err));
    });
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => {
      finish(reject, authError('AUTH_TIMEOUT',
        'Google sign-in timed out waiting in your browser. Please try again. If Google showed "Access blocked", this account is not an approved tester yet (Google Auth Platform > Audience > Test users).'));
    }, waitTimeoutMs);
    if (timer.unref) timer.unref();

    listenLoopback(server, async (listeningPort) => {
      port = listeningPort;
      if (settled) return;
      const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: clientId,
        redirect_uri: `http://localhost:${port}`,
        response_type: 'code',
        scope: 'openid email profile',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        prompt: 'select_account',
      }).toString();
      try {
        await openExternalChecked(openExternal, authUrl, { timeoutMs: openTimeoutMs, signal, label });
      } catch (e) {
        finish(reject, e);
        return;
      }
      if (!settled && opts.onBrowserOpened) {
        try { opts.onBrowserOpened(authUrl); } catch { /* notification only */ }
      }
    });
  });

  if (signal && signal.aborted) throw cancelledError(label);

  const { res: tokenRes, data: tokens } = await fetchJsonWithTimeout(fetchImpl,
    'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }).toString(),
    }, {
      timeoutMs: fetchTimeoutMs, signal, label,
      timeoutMessage: 'Google sign-in timed out contacting Google. Check your internet connection and try again.',
      networkMessage: 'Could not reach Google to finish sign-in. Check your internet connection and try again.',
    });
  if (!tokenRes || !tokenRes.ok || !tokens.access_token) {
    throw new Error('Google sign-in failed: ' + (tokens.error_description || tokens.error || (tokenRes && tokenRes.status) || 'unknown error'));
  }

  const { res: infoRes, data: info } = await fetchJsonWithTimeout(fetchImpl,
    'https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    }, {
      timeoutMs: fetchTimeoutMs, signal, label,
      timeoutMessage: 'Google sign-in timed out reading your Google profile. Check your internet connection and try again.',
      networkMessage: 'Could not reach Google to read your profile. Check your internet connection and try again.',
    });
  if (!infoRes || !infoRes.ok || !info.email) {
    throw new Error('Could not read your Google profile. Please try again.');
  }

  return {
    provider: 'google',
    name: info.name || '',
    email: info.email,
    picture: info.picture || '',
    signedInAt: new Date().toISOString(),
  };
}

/* GitHub sign-in: direct OAuth browser authorization (no device code).
   githubStart resolves only once the browser has actually opened (or
   rejects with the specific reason it could not: not configured,
   cancelled, browser failed, timed out) — it never hangs before the
   browser appears. githubWait then waits for authorization + profile. */
let githubEntry = null;

async function githubStart(openExternal, opts = {}) {
  const label = 'GitHub sign-in';
  const entry = beginPending('github', opts.signal || null);
  const signal = entry.controller.signal;
  githubEntry = entry;

  let resolveBrowser;
  let rejectBrowser;
  const browserOpened = new Promise((resolve, reject) => {
    resolveBrowser = resolve;
    rejectBrowser = reject;
  });

  entry.promise = (async () => {
    const token = await githubAuthorize({
      scope: 'read:user user:email',
      openExternal,
      fetchImpl: opts.fetchImpl || null,
      signal,
      label,
      waitTimeoutMs: opts.waitTimeoutMs,
      fetchTimeoutMs: opts.fetchTimeoutMs,
      assertTimeoutMs: opts.assertTimeoutMs,
      openTimeoutMs: opts.openTimeoutMs,
      onBrowserOpened: () => resolveBrowser({ browserOpened: true }),
    });
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Vertex' };
    const { res: userRes, data: user } = await fetchJsonWithTimeout(opts.fetchImpl || null,
      'https://api.github.com/user', { headers }, {
        timeoutMs: opts.fetchTimeoutMs, signal, label,
        timeoutMessage: 'GitHub sign-in timed out reading your GitHub profile. Check your internet connection and try again.',
        networkMessage: 'Could not reach GitHub to read your profile. Check your internet connection and try again.',
      });
    if (!userRes || !userRes.ok || !(user.login || user.id)) {
      throw new Error('GitHub sign-in failed: could not read your GitHub profile'
        + (userRes && userRes.status ? ` (HTTP ${userRes.status})` : '') + '. Please try again.');
    }
    let email = user.email || '';
    if (!email) {
      // Best effort only: a missing/slow emails lookup must not fail or
      // hang an otherwise successful sign-in. Cancellation still wins.
      try {
        const { data: emails } = await fetchJsonWithTimeout(opts.fetchImpl || null,
          'https://api.github.com/user/emails', { headers }, {
            timeoutMs: opts.fetchTimeoutMs, signal, label,
            timeoutMessage: 'GitHub sign-in timed out reading your GitHub email.',
          });
        email = (Array.isArray(emails) && (emails.find((e) => e.primary) || emails[0])?.email) || '';
      } catch (e) {
        if (e && e.code === 'AUTH_CANCELLED') throw e;
        email = '';
      }
    }
    if (signal.aborted) throw cancelledError(label);
    return {
      provider: 'github',
      name: user.name || user.login || '',
      email,
      picture: user.avatar_url || '',
      signedInAt: new Date().toISOString(),
    };
  })();
  // The wait side (githubWait) reports the outcome; this catch only
  // prevents an unhandled rejection if the renderer abandons the wait
  // (e.g. after cancelling) and clears the pending slot either way.
  entry.promise.then(
    () => { endPending(entry); if (githubEntry === entry) { /* keep for githubWait */ } },
    () => { endPending(entry); },
  );
  entry.promise.catch(() => {});
  // If the flow finishes/fails before the browser opens, githubStart
  // must say so instead of waiting forever.
  entry.promise.then(
    () => resolveBrowser({ browserOpened: true }),
    (e) => rejectBrowser(e),
  );

  try {
    return await browserOpened;
  } catch (e) {
    if (githubEntry === entry) githubEntry = null;
    throw e;
  }
}

async function githubWait() {
  const entry = githubEntry;
  if (!entry || !entry.promise) {
    throw new Error('No GitHub sign-in is in progress. Please click Continue with GitHub again.');
  }
  try {
    return await entry.promise;
  } finally {
    if (githubEntry === entry) githubEntry = null;
    endPending(entry);
  }
}

module.exports = {
  googleSignIn,
  googleConfig,
  googleMcpConfig,
  githubStart,
  githubWait,
  cancelLogin,
  cancelAuth: cancelLogin,
  isLoginPending,
};

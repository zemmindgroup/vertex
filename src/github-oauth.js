'use strict';
/* Direct GitHub OAuth (authorization code + PKCE, loopback redirect).
   No device code: browser opens github.com/login/oauth/authorize, user
   clicks Authorize, GitHub redirects to http://localhost:<port>/callback.
   Token exchange: GitHub OAuth Apps require the client secret, so the
   exchange goes through the Vertex backend (secret stays in Vercel env
   VERTEX_GITHUB_CLIENT_SECRET), or a local env secret for development.
   OAuth App settings needed: Authorization callback URL = http://localhost/callback
   (GitHub allows any localhost port, but the host must match exactly:
   sending 127.0.0.1 against a localhost callback fails redirect_uri).

   Every network/browser step here is bounded and cancellable: a login
   must never sit spinning forever. Fetches time out (even if the fetch
   implementation ignores AbortSignal), opening the browser is awaited
   and checked, and an AbortSignal from the caller cancels the whole
   flow — before the browser opens, while waiting for the callback, or
   during token exchange. */
const http = require('http');
const { listenLoopback } = require('./loopback');
const crypto = require('crypto');

const CLIENT_ID = ((process.env.VERTEX_GITHUB_CLIENT_ID || '').trim() || 'Ov23liiaKQ6o90Zkl9PY');
const BACKEND = ((process.env.VERTEX_BACKEND_URL || '').trim() || 'https://vertex-backend-xi.vercel.app').replace(/\/+$/, '');

const DEFAULT_WAIT_TIMEOUT_MS = 90 * 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 15 * 1000;
const DEFAULT_ASSERT_TIMEOUT_MS = 5 * 1000;
const DEFAULT_OPEN_TIMEOUT_MS = 10 * 1000;

function b64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

function authError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}
const cancelledError = (label) =>
  authError('AUTH_CANCELLED', `${label} was cancelled. You can try again.`);
const notConfiguredError = () => authError(
  'AUTH_NOT_CONFIGURED',
  'GitHub sign-in is not configured on the Vertex server yet (missing VERTEX_GITHUB_CLIENT_SECRET in Vercel). Please try again later.',
);

/* Fetch JSON with a hard deadline covering headers AND body, plus caller
   cancellation. The race matters: a fetch that ignores AbortSignal (or a
   body that stalls) still cannot hang login past timeoutMs. */
async function fetchJsonWithTimeout(fetchImpl, url, options = {}, opts = {}) {
  const {
    timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    signal = null,
    label = 'Sign-in',
    timeoutMessage = `${label} timed out. Check your internet connection and try again.`,
    networkMessage = null,
  } = opts;
  if (signal && signal.aborted) throw cancelledError(label);
  const f = fetchImpl || fetch;
  const controller = new AbortController();
  let timedOut = false;
  let rejectDeadline;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  const timer = setTimeout(() => {
    timedOut = true;
    try { controller.abort(); } catch { /* noop */ }
    rejectDeadline(authError('AUTH_TIMEOUT', timeoutMessage));
  }, timeoutMs);
  const onAbort = () => {
    try { controller.abort(); } catch { /* noop */ }
    rejectDeadline(cancelledError(label));
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const work = (async () => {
    const res = await f(url, { ...options, signal: controller.signal });
    const data = res && typeof res.json === 'function'
      ? await res.json().catch(() => ({}))
      : {};
    return { res, data: data || {} };
  })();
  try {
    return await Promise.race([work, deadline]);
  } catch (e) {
    if (e && (e.code === 'AUTH_TIMEOUT' || e.code === 'AUTH_CANCELLED')) throw e;
    if (signal && signal.aborted) throw cancelledError(label);
    if (timedOut) throw authError('AUTH_TIMEOUT', timeoutMessage, e);
    if (networkMessage) throw authError('AUTH_NETWORK', networkMessage, e);
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/* Await shell.openExternal and check it. Electron resolves with undefined
   on success and rejects when there is no usable default browser; some
   platforms/mocks resolve false. A hang is bounded by timeoutMs, and
   caller cancellation wins immediately. */
async function openExternalChecked(openExternal, url, opts = {}) {
  const {
    timeoutMs = DEFAULT_OPEN_TIMEOUT_MS,
    signal = null,
    label = 'Sign-in',
  } = opts;
  if (signal && signal.aborted) throw cancelledError(label);
  if (typeof openExternal !== 'function') {
    throw authError('AUTH_BROWSER_FAILED',
      `${label} could not open your browser. Set a default browser and try again.`);
  }
  let rejectDeadline;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  const timer = setTimeout(() => {
    rejectDeadline(authError('AUTH_TIMEOUT',
      `${label} timed out opening your browser. Set a default browser and try again.`));
  }, timeoutMs);
  const onAbort = () => rejectDeadline(cancelledError(label));
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => openExternal(url)),
      deadline,
    ]);
    if (result === false) {
      throw authError('AUTH_BROWSER_FAILED',
        `${label} could not open your browser. Set a default browser and try again.`);
    }
    if (signal && signal.aborted) throw cancelledError(label);
    return true;
  } catch (e) {
    if (e && (e.code === 'AUTH_TIMEOUT' || e.code === 'AUTH_CANCELLED' || e.code === 'AUTH_BROWSER_FAILED')) throw e;
    if (signal && signal.aborted) throw cancelledError(label);
    throw authError('AUTH_BROWSER_FAILED',
      `${label} could not open your browser. Set a default browser and try again.`, e);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function exchangeCode({ code, redirectUri, verifier, fetchImpl, signal, fetchTimeoutMs, label = 'GitHub sign-in' }) {
  const localSecret = process.env.VERTEX_GITHUB_CLIENT_SECRET || '';
  if (localSecret) {
    const { res, data } = await fetchJsonWithTimeout(fetchImpl,
      'https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: localSecret, code, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
      }, {
        timeoutMs: fetchTimeoutMs, signal, label,
        timeoutMessage: `${label} timed out contacting GitHub. Check your internet connection and try again.`,
        networkMessage: 'Could not reach GitHub. Check your internet connection and try again.',
      });
    if (!data.access_token) {
      throw new Error('GitHub authorization failed: ' + (data.error_description || data.error || (res && res.status) || 'unknown error'));
    }
    return data.access_token;
  }
  const { res, data } = await fetchJsonWithTimeout(fetchImpl,
    BACKEND + '/api/github/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, redirectUri, codeVerifier: verifier }),
    }, {
      timeoutMs: fetchTimeoutMs, signal, label,
      timeoutMessage: `${label} timed out contacting the Vertex server. Check your internet connection and try again.`,
      networkMessage: 'Could not reach the Vertex server. Check your internet connection and try again.',
    });
  if (!data.access_token) {
    if (res && res.status === 503) throw notConfiguredError();
    throw new Error(data.error || 'GitHub sign-in failed. Please try again.');
  }
  return data.access_token;
}

/* Fast pre-check so a missing server secret fails before the browser
   opens. Bounded: if the status check itself is slow/offline we proceed
   anyway (the exchange reports clearly, with its own timeout) instead of
   leaving the user staring at a spinner before any browser appears.
   Cancellation, however, always wins. */
async function assertConfigured(fetchImpl, opts = {}) {
  if (process.env.VERTEX_GITHUB_CLIENT_SECRET) return;
  const { signal = null, assertTimeoutMs = DEFAULT_ASSERT_TIMEOUT_MS, label = 'GitHub sign-in' } = opts;
  if (signal && signal.aborted) throw cancelledError(label);
  try {
    const { data } = await fetchJsonWithTimeout(fetchImpl,
      BACKEND + '/api/github/status', {}, {
        timeoutMs: assertTimeoutMs, signal, label,
        timeoutMessage: `${label} timed out contacting the Vertex server.`,
      });
    if (data && data.configured === false) throw notConfiguredError();
  } catch (e) {
    if (e && (e.code === 'AUTH_NOT_CONFIGURED' || e.code === 'AUTH_CANCELLED')) throw e;
    /* offline / slow / old backend: proceed, exchange will report clearly */
  }
}

async function githubAuthorize({
  scope,
  openExternal,
  fetchImpl,
  signal = null,
  label = 'GitHub authorization',
  waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
  fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  assertTimeoutMs = DEFAULT_ASSERT_TIMEOUT_MS,
  openTimeoutMs = DEFAULT_OPEN_TIMEOUT_MS,
  onBrowserOpened = null,
} = {}) {
  if (signal && signal.aborted) throw cancelledError(label);
  await assertConfigured(fetchImpl, { signal, assertTimeoutMs, label });
  if (signal && signal.aborted) throw cancelledError(label);

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  return new Promise((resolve, reject) => {
    let settled = false;
    let callbackClaimed = false;
    let port = null;
    let timer = null;

    const server = http.createServer(async (req, res) => {
      const page = (title, msg) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#09090B;color:#F4F4F5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div></body></html>`);
        } catch { /* browser already gone */ }
      };
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { page('Vertex', 'Waiting for GitHub authorization…'); return; }
      if (url.pathname !== '/callback') { page('Vertex', 'Waiting for GitHub authorization…'); return; }
      if (callbackClaimed) { page('Vertex', 'Authorization already received. You can close this tab and return to the app.'); return; }
      // Claim synchronously: a duplicate callback (refresh, IPv4+IPv6,
      // double click) must not start a second token exchange with the
      // same single-use code.
      callbackClaimed = true;
      if (url.searchParams.get('error')) {
        page('Cancelled', 'You can close this tab and return to Vertex.');
        finish(reject, cancelledError(label));
        return;
      }
      if (url.searchParams.get('state') !== state) {
        page('Failed', 'Security check failed. Try again from Vertex.');
        finish(reject, new Error('GitHub authorization security check failed. Please try again.'));
        return;
      }
      const code = url.searchParams.get('code');
      if (!code) {
        page('Failed', 'No authorization code received.');
        finish(reject, new Error('GitHub authorization failed: no code received. Please try again.'));
        return;
      }
      const redirectUri = `http://localhost:${port}/callback`;
      // Browser wait is over; the exchange has its own fetch timeout, so
      // a user who authorizes at the last second is not cut off mid-exchange.
      if (timer) { clearTimeout(timer); timer = null; }
      try {
        const token = await exchangeCode({ code, redirectUri, verifier, fetchImpl, signal, fetchTimeoutMs, label });
        if (signal && signal.aborted) { page('Cancelled', 'You can close this tab and return to Vertex.'); finish(reject, cancelledError(label)); return; }
        page('Connected to Vertex', 'You can close this tab and return to the app.');
        finish(resolve, token);
      } catch (e) {
        page('Failed', 'Return to Vertex for details.');
        finish(reject, e);
      }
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
        `${label} could not start its local sign-in listener. Please try again.`, err));
    });
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => {
      finish(reject, authError('AUTH_TIMEOUT',
        `${label} timed out waiting in your browser. Please try again.`));
    }, waitTimeoutMs);
    if (timer.unref) timer.unref();

    listenLoopback(server, async (listeningPort) => {
      port = listeningPort;
      if (settled) return;
      const redirectUri = `http://localhost:${port}/callback`;
      const authUrl = 'https://github.com/login/oauth/authorize?' + new URLSearchParams({
        client_id: CLIENT_ID, redirect_uri: redirectUri, scope, state,
        code_challenge: challenge, code_challenge_method: 'S256',
        // Always show GitHub's account picker: without this, a browser
        // already signed in to GitHub (with Vertex previously
        // authorized) silently redirects back — no authorization is
        // ever asked and the user cannot choose/confirm the account.
        // GitHub offers no force-consent parameter; the full
        // Authorize page still appears on first grant / scope change.
        prompt: 'select_account',
      }).toString();
      try {
        await openExternalChecked(openExternal, authUrl, { timeoutMs: openTimeoutMs, signal, label });
      } catch (e) {
        finish(reject, e);
        return;
      }
      if (!settled && onBrowserOpened) {
        try { onBrowserOpened(authUrl); } catch { /* caller notification only */ }
      }
    });
  });
}

module.exports = {
  githubAuthorize,
  CLIENT_ID,
  // Shared with src/auth.js (Google flow) so both logins behave the same.
  fetchJsonWithTimeout,
  openExternalChecked,
  authError,
  cancelledError,
  assertConfigured,
  exchangeCode,
};

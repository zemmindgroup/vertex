'use strict';
/* Real Google sign-in for the desktop app: OAuth 2.0 for installed apps
   with PKCE and a loopback redirect. The system browser opens Google's
   sign-in page; Google redirects back to http://127.0.0.1:<port>, we
   exchange the code for tokens and fetch the user's profile.
   Client config comes from src/google-oauth.json (the file downloaded
   from Google Cloud Console) or VERTEX_GOOGLE_CLIENT_ID/SECRET env vars.
   For installed apps Google treats the client secret as non-confidential;
   PKCE is what protects the flow. */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function googleConfig() {
  if (process.env.VERTEX_GOOGLE_CLIENT_ID) {
    return {
      clientId: process.env.VERTEX_GOOGLE_CLIENT_ID,
      clientSecret: process.env.VERTEX_GOOGLE_CLIENT_SECRET || '',
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'google-oauth.json'), 'utf8'));
    const c = raw.installed || raw.web || {};
    return { clientId: c.client_id || '', clientSecret: c.client_secret || '' };
  } catch {
    return { clientId: '', clientSecret: '' };
  }
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function googleSignIn(openExternal) {
  const { clientId, clientSecret } = googleConfig();
  if (!clientId) throw new Error('Google sign-in is not configured yet (missing OAuth client).');

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  const { code, redirectUri } = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const done = (status, title, msg) => {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#09090B;color:#F4F4F5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div></body></html>`);
      };
      if (url.searchParams.get('error')) {
        done(400, 'Sign-in cancelled', 'You can close this tab and return to Vertex.');
        server.close();
        reject(new Error('Google sign-in was cancelled.'));
        return;
      }
      const gotCode = url.searchParams.get('code');
      if (!gotCode) { done(404, 'Vertex', 'Waiting for Google sign-in…'); return; }
      if (url.searchParams.get('state') !== state) {
        done(400, 'Sign-in failed', 'Security check failed. Please try again from Vertex.');
        server.close();
        reject(new Error('Google sign-in security check failed.'));
        return;
      }
      done(200, 'Signed in to Vertex', 'You can close this tab and return to the app.');
      const port = server.address().port;
      server.close();
      resolve({ code: gotCode, redirectUri: `http://localhost:${port}` });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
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
      openExternal(authUrl);
    });
    setTimeout(() => { try { server.close(); } catch { /* noop */ } reject(new Error('Google login browser mein ho gaya lekin app tak nahi pohancha. Dobara Continue with Google dabayein.')); }, 2 * 60 * 1000).unref();
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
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
  });
  const tokens = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokens.access_token) {
    throw new Error('Google sign-in failed: ' + (tokens.error_description || tokens.error || tokenRes.status));
  }

  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  const info = await infoRes.json().catch(() => ({}));
  if (!infoRes.ok || !info.email) throw new Error('Could not read your Google profile.');

  return {
    provider: 'google',
    name: info.name || '',
    email: info.email,
    picture: info.picture || '',
    signedInAt: new Date().toISOString(),
  };
}


/* GitHub sign-in: OAuth Device Flow (no client secret needed on desktop).
   The user gets a short code, enters it on github.com/login/device,
   and we poll until GitHub approves. Requires "Enable Device Flow"
   checked in the GitHub OAuth App settings. */
const GITHUB_CLIENT_ID = process.env.VERTEX_GITHUB_CLIENT_ID || 'Ov23liiaKQ6o90Zkl9PY';
let githubPending = null;

async function githubStart(openExternal) {
  const res = await fetch('https://github.com/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: GITHUB_CLIENT_ID, scope: 'read:user user:email' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.device_code) {
    throw new Error('GitHub login start nahi hua. OAuth App settings mein "Enable Device Flow" on karein.');
  }
  githubPending = {
    deviceCode: data.device_code,
    interval: Math.max(5, data.interval || 5),
    expiresAt: Date.now() + (data.expires_in || 900) * 1000,
  };
  openExternal(data.verification_uri_complete || data.verification_uri || 'https://github.com/login/device');
  return { userCode: data.user_code, verificationUri: data.verification_uri };
}

async function githubWait() {
  if (!githubPending) throw new Error('GitHub login pehle start karein.');
  const { deviceCode, expiresAt } = githubPending; let interval = githubPending.interval;
  while (Date.now() < expiresAt) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    let res;
    try { res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: GITHUB_CLIENT_ID,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device-code',
      }),
    }); } catch { continue; }
    const data = await res.json().catch(() => ({}));
    if (data.error === 'slow_down') interval += 5;
    if (data.access_token) {
      githubPending = null;
      const headers = { Authorization: `Bearer ${data.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Vertex' };
      const user = await (await fetch('https://api.github.com/user', { headers })).json();
      let email = user.email || '';
      if (!email) {
        const emails = await (await fetch('https://api.github.com/user/emails', { headers })).json().catch(() => []);
        email = (Array.isArray(emails) && (emails.find((e) => e.primary) || emails[0])?.email) || '';
      }
      return {
        provider: 'github',
        name: user.name || user.login || '',
        email,
        picture: user.avatar_url || '',
        signedInAt: new Date().toISOString(),
      };
    }
    if (data.error && data.error !== 'authorization_pending' && data.error !== 'slow_down') {
      githubPending = null;
      throw new Error('GitHub login fail: ' + data.error);
    }
  }
  githubPending = null;
  throw new Error('GitHub login ka time khatam ho gaya. Dobara try karein.');
}

module.exports = { googleSignIn, googleConfig, githubStart, githubWait };

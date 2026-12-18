'use strict';
/* Direct GitHub OAuth (authorization code + PKCE, loopback redirect).
   No device code: browser opens github.com/login/oauth/authorize, user
   clicks Authorize, GitHub redirects to http://127.0.0.1:<port>/callback.
   Token exchange: GitHub OAuth Apps require the client secret, so the
   exchange goes through the Vertex backend (secret stays in Vercel env
   VERTEX_GITHUB_CLIENT_SECRET), or a local env secret for development.
   OAuth App settings needed: Authorization callback URL = http://localhost/callback
   (GitHub allows any localhost port). */
const http = require('http');
const crypto = require('crypto');

const CLIENT_ID = (process.env.VERTEX_GITHUB_CLIENT_ID || 'Ov23liiaKQ6o90Zkl9PY').trim();
const BACKEND = (process.env.VERTEX_BACKEND_URL || 'https://vertex-backend-xi.vercel.app').replace(/\/$/, '');

function b64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

async function exchangeCode({ code, redirectUri, verifier, fetchImpl }) {
  const f = fetchImpl || fetch;
  const localSecret = process.env.VERTEX_GITHUB_CLIENT_SECRET || '';
  if (localSecret) {
    const res = await f('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: localSecret, code, redirect_uri: redirectUri, code_verifier: verifier }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.access_token) throw new Error('GitHub authorization failed: ' + (data.error_description || data.error || res.status));
    return data.access_token;
  }
  const res = await f(BACKEND + '/api/github/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, redirectUri, codeVerifier: verifier }),
  }).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : {};
  if (!res || !data.access_token) {
    throw new Error(data.error || 'GitHub connect backend se nahi hua. Backend mein VERTEX_GITHUB_CLIENT_SECRET set karein aur GitHub OAuth App mein callback URL http://localhost/callback rakhein.');
  }
  return data.access_token;
}

function githubAuthorize({ scope, openExternal, fetchImpl }) {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));
  return new Promise((resolve, reject) => {
    let settled = false;
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const page = (title, msg) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#09090B;color:#F4F4F5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div></body></html>`);
      };
      if (url.pathname !== '/callback') { page('Vertex', 'Waiting for GitHub authorization…'); return; }
      const finish = (fn, val) => { if (!settled) { settled = true; try { server.close(); } catch {} fn(val); } };
      if (url.searchParams.get('error')) { page('Cancelled', 'You can close this tab and return to Vertex.'); finish(reject, new Error('GitHub authorization was cancelled.')); return; }
      if (url.searchParams.get('state') !== state) { page('Failed', 'Security check failed. Try again from Vertex.'); finish(reject, new Error('GitHub authorization security check failed.')); return; }
      const code = url.searchParams.get('code');
      if (!code) { page('Failed', 'No authorization code received.'); finish(reject, new Error('GitHub authorization failed.')); return; }
      const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
      try {
        const token = await exchangeCode({ code, redirectUri, verifier, fetchImpl });
        page('Connected to Vertex', 'You can close this tab and return to the app.');
        finish(resolve, token);
      } catch (e) { page('Failed', 'Return to Vertex for details.'); finish(reject, e); }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
      const authUrl = 'https://github.com/login/oauth/authorize?' + new URLSearchParams({
        client_id: CLIENT_ID, redirect_uri: redirectUri, scope, state,
        code_challenge: challenge, code_challenge_method: 'S256',
      }).toString();
      if (openExternal) openExternal(authUrl);
    });
    setTimeout(() => { try { server.close(); } catch {} if (!settled) { settled = true; reject(new Error('GitHub authorization timed out — dobara Connect dabayein.')); } }, 5 * 60 * 1000).unref();
  });
}

module.exports = { githubAuthorize, CLIENT_ID };

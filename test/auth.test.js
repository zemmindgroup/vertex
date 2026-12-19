'use strict';
/* Login must never hang: timeouts, cancellation, browser-open checks,
   specific errors, and a working next attempt after every failure.
   Run: node --test test/auth.test.js */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

// Deterministic exchange route (backend) regardless of the shell env.
delete process.env.VERTEX_GITHUB_CLIENT_SECRET;

const auth = require('../src/auth');
const { githubAuthorize, fetchJsonWithTimeout } = require('../src/github-oauth');
const { listenLoopback } = require('../src/loopback');

const GOOGLE_CONFIG = { clientId: 'test-client-id', clientSecret: 'test-client-secret' };

function jsonRes(data, ok = true, status = 200) {
  return { ok, status, json: async () => data };
}

async function waitFor(fn, what = 'condition', timeoutMs = 3000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function expectRefused(url) {
  await assert.rejects(
    fetch(url, { signal: AbortSignal.timeout(1500) }),
    (e) => e.name !== 'TimeoutError' && e.name !== 'AbortError',
    'expected connection refused for ' + url,
  );
}

function callbackUrl(authUrl, extra = {}) {
  const auth = new URL(authUrl);
  const cb = new URL(auth.searchParams.get('redirect_uri'));
  cb.searchParams.set('state', auth.searchParams.get('state'));
  for (const [k, v] of Object.entries(extra)) cb.searchParams.set(k, v);
  return cb.toString();
}

function makeGoogleFetch({ hangToken = false } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes('oauth2.googleapis.com/token')) {
      if (hangToken) return new Promise(() => {}); // ignores AbortSignal
      return jsonRes({ access_token: 'google-token' });
    }
    if (String(url).includes('openidconnect.googleapis.com')) {
      return jsonRes({ name: 'Test User', email: 'user@example.com', picture: 'https://example.com/p.png' });
    }
    throw new Error('unexpected fetch ' + url);
  };
  impl.calls = calls;
  return impl;
}

function makeGithubFetch({
  status = { configured: true },
  hangStatus = false,
  hangExchange = false,
  user = { login: 'octo', name: 'Octo Cat', email: null, avatar_url: 'https://example.com/a.png' },
  userStatus = 200,
  emails = [{ email: 'octo@example.com', primary: true }],
} = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('/api/github/status')) {
      if (hangStatus) return new Promise(() => {}); // ignores AbortSignal
      return jsonRes(status);
    }
    if (u.includes('/api/github/exchange') || u.includes('github.com/login/oauth/access_token')) {
      if (hangExchange) return new Promise(() => {});
      return jsonRes({ access_token: 'github-token' });
    }
    if (u.endsWith('/user/emails')) return jsonRes(emails);
    if (u.endsWith('/user')) return jsonRes(user, userStatus === 200, userStatus);
    throw new Error('unexpected fetch ' + url);
  };
  impl.calls = calls;
  impl.exchangeCount = () => calls.filter((c) => c.url.includes('exchange') || c.url.includes('access_token')).length;
  return impl;
}

test('auth login: bounded, cancellable, specific errors', async (t) => {
  await t.test('google not configured fails fast, browser never opens', async () => {
    let opened = false;
    const openExternal = () => { opened = true; };
    await assert.rejects(
      auth.googleSignIn(openExternal, { config: { clientId: '', clientSecret: '' } }),
      /Google sign-in is not configured in this build.*missing OAuth client ID/,
    );
    await assert.rejects(
      auth.googleSignIn(openExternal, { config: { clientId: 'x', clientSecret: '  ' } }),
      /missing OAuth client secret/,
    );
    assert.equal(opened, false);
    assert.equal(auth.cancelLogin(), false);
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('githubWait with nothing pending is specific', async () => {
    await assert.rejects(auth.githubWait(), /No GitHub sign-in is in progress/);
  });

  await t.test('google happy path: localhost redirect, PKCE exchange, profile', async () => {
    let authUrl = '';
    const fetchImpl = makeGoogleFetch();
    const promise = auth.googleSignIn((u) => { authUrl = u; }, { config: GOOGLE_CONFIG, fetchImpl });
    await waitFor(() => authUrl, 'google auth url');
    const url = new URL(authUrl);
    assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.match(url.searchParams.get('redirect_uri'), /^http:\/\/localhost:\d+$/);
    assert.ok(url.searchParams.get('code_challenge'));
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const res = await fetch(callbackUrl(authUrl, { code: 'auth-code' }));
    assert.match(await res.text(), /Signed in to Vertex/);
    const profile = await promise;
    assert.equal(profile.provider, 'google');
    assert.equal(profile.email, 'user@example.com');
    const tokenCall = fetchImpl.calls.find((c) => c.url.includes('/token'));
    const body = new URLSearchParams(tokenCall.opts.body);
    assert.equal(body.get('code'), 'auth-code');
    assert.equal(body.get('redirect_uri'), url.searchParams.get('redirect_uri'));
    assert.ok(body.get('code_verifier'));
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('google cancel closes loopback and next attempt works', async () => {
    let authUrl = '';
    const promise = auth.googleSignIn((u) => { authUrl = u; },
      { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch() });
    const rejection = assert.rejects(promise, /Google sign-in was cancelled/);
    await waitFor(() => authUrl, 'google auth url');
    assert.equal(auth.isLoginPending(), true);
    assert.equal(auth.cancelLogin(), true);
    await rejection;
    await expectRefused(new URL(authUrl).searchParams.get('redirect_uri'));
    assert.equal(auth.cancelLogin(), false);

    // Next attempt works immediately.
    let authUrl2 = '';
    const promise2 = auth.googleSignIn((u) => { authUrl2 = u; },
      { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch() });
    await waitFor(() => authUrl2, 'second google auth url');
    await fetch(callbackUrl(authUrl2, { code: 'code-2' }));
    assert.equal((await promise2).email, 'user@example.com');
  });

  await t.test('google browser-open failure is specific and closes loopback', async () => {
    let authUrl = '';
    await assert.rejects(
      auth.googleSignIn((u) => { authUrl = u; throw new Error('no browser'); },
        { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch() }),
      /Google sign-in could not open your browser/,
    );
    await expectRefused(new URL(authUrl).searchParams.get('redirect_uri'));
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('google browser wait times out specifically', async () => {
    let authUrl = '';
    await assert.rejects(
      auth.googleSignIn((u) => { authUrl = u; },
        { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch(), waitTimeoutMs: 60 }),
      /Google sign-in timed out waiting in your browser/,
    );
    await expectRefused(new URL(authUrl).searchParams.get('redirect_uri'));
  });

  await t.test('google token fetch that hangs still times out', async () => {
    let authUrl = '';
    const promise = auth.googleSignIn((u) => { authUrl = u; },
      { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch({ hangToken: true }), fetchTimeoutMs: 60 });
    const rejection = assert.rejects(promise, /Google sign-in timed out contacting Google/);
    await waitFor(() => authUrl, 'google auth url');
    await fetch(callbackUrl(authUrl, { code: 'auth-code' }));
    await rejection;
  });

  await t.test('google state mismatch rejects and closes loopback', async () => {
    let authUrl = '';
    const promise = auth.googleSignIn((u) => { authUrl = u; },
      { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch() });
    const rejection = assert.rejects(promise, /security check failed/);
    await waitFor(() => authUrl, 'google auth url');
    const cb = new URL(new URL(authUrl).searchParams.get('redirect_uri'));
    cb.searchParams.set('code', 'x');
    cb.searchParams.set('state', 'wrong');
    await fetch(cb);
    await rejection;
    await expectRefused(cb.origin);
  });

  await t.test('github happy path: start resolves after browser opens, wait returns profile', async () => {
    let authUrl = '';
    const fetchImpl = makeGithubFetch();
    const started = await auth.githubStart((u) => { authUrl = u; }, { fetchImpl });
    assert.deepEqual(started, { browserOpened: true });
    assert.ok(authUrl, 'browser opened before githubStart resolved');
    const url = new URL(authUrl);
    assert.match(url.searchParams.get('redirect_uri'), /^http:\/\/localhost:\d+\/callback$/);
    const waitPromise = auth.githubWait();
    const res = await fetch(callbackUrl(authUrl, { code: 'gh-code' }));
    assert.match(await res.text(), /Connected to Vertex/);
    const profile = await waitPromise;
    assert.equal(profile.provider, 'github');
    assert.equal(profile.name, 'Octo Cat');
    assert.equal(profile.email, 'octo@example.com'); // from /user/emails fallback
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('github status check that hangs cannot block the browser', async () => {
    let authUrl = '';
    const fetchImpl = makeGithubFetch({ hangStatus: true });
    const started = await auth.githubStart((u) => { authUrl = u; },
      { fetchImpl, assertTimeoutMs: 60 });
    assert.deepEqual(started, { browserOpened: true });
    assert.ok(authUrl);
    const waitPromise = auth.githubWait();
    const rejection = assert.rejects(waitPromise, /GitHub sign-in was cancelled/);
    assert.equal(auth.cancelLogin(), true);
    await rejection;
    await expectRefused(new URL(authUrl).searchParams.get('redirect_uri'));
  });

  await t.test('github cancel during status check: browser never opens', async () => {
    let opened = false;
    const fetchImpl = makeGithubFetch({ hangStatus: true });
    const startPromise = auth.githubStart(() => { opened = true; }, { fetchImpl });
    const rejection = assert.rejects(startPromise, /GitHub sign-in was cancelled/);
    await waitFor(() => fetchImpl.calls.length === 1, 'status check started');
    assert.equal(auth.cancelLogin(), true);
    await rejection;
    assert.equal(opened, false);
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('github browser-open that hangs times out specifically', async () => {
    await assert.rejects(
      auth.githubStart(() => new Promise(() => {}),
        { fetchImpl: makeGithubFetch(), openTimeoutMs: 60 }),
      /GitHub sign-in timed out opening your browser/,
    );
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('github not configured fails before browser, next attempt works', async () => {
    let opened = false;
    await assert.rejects(
      auth.githubStart(() => { opened = true; },
        { fetchImpl: makeGithubFetch({ status: { configured: false } }) }),
      /GitHub sign-in is not configured on the Vertex server/,
    );
    assert.equal(opened, false);
    assert.equal(auth.isLoginPending(), false);

    let authUrl = '';
    await auth.githubStart((u) => { authUrl = u; }, { fetchImpl: makeGithubFetch() });
    const waitPromise = auth.githubWait();
    await fetch(callbackUrl(authUrl, { code: 'gh-code' }));
    assert.equal((await waitPromise).provider, 'github');
  });

  await t.test('github browser-open returning false is a specific failure', async () => {
    await assert.rejects(
      auth.githubStart(() => false, { fetchImpl: makeGithubFetch() }),
      /GitHub sign-in could not open your browser/,
    );
    assert.equal(auth.isLoginPending(), false);
  });

  await t.test('github duplicate callback exchanges once; cancel during exchange wins', async () => {
    let authUrl = '';
    const fetchImpl = makeGithubFetch({ hangExchange: true });
    await auth.githubStart((u) => { authUrl = u; }, { fetchImpl });
    const waitPromise = auth.githubWait();
    const rejection = assert.rejects(waitPromise, /GitHub sign-in was cancelled/);
    const cb = callbackUrl(authUrl, { code: 'gh-code' });
    const first = fetch(cb).then((r) => r.text());
    await waitFor(() => fetchImpl.exchangeCount() === 1, 'exchange started');
    const second = await (await fetch(cb)).text();
    assert.match(second, /already received/);
    assert.equal(fetchImpl.exchangeCount(), 1);
    assert.equal(auth.cancelLogin(), true);
    await rejection;
    assert.match(await first, /Failed/);
    await expectRefused(new URL(authUrl).searchParams.get('redirect_uri'));
  });

  await t.test('github exchange that hangs times out specifically', async () => {
    let authUrl = '';
    const fetchImpl = makeGithubFetch({ hangExchange: true });
    await auth.githubStart((u) => { authUrl = u; }, { fetchImpl, fetchTimeoutMs: 60 });
    const waitPromise = auth.githubWait();
    const rejection = assert.rejects(waitPromise,
      /GitHub sign-in timed out contacting the Vertex server/);
    const res = await fetch(callbackUrl(authUrl, { code: 'gh-code' }));
    assert.match(await res.text(), /Failed/);
    await rejection;
  });

  await t.test('github profile HTTP failure is specific', async () => {
    let authUrl = '';
    const fetchImpl = makeGithubFetch({ userStatus: 401, user: { message: 'Bad credentials' } });
    await auth.githubStart((u) => { authUrl = u; }, { fetchImpl });
    const waitPromise = auth.githubWait();
    const rejection = assert.rejects(waitPromise, /could not read your GitHub profile \(HTTP 401\)/);
    await fetch(callbackUrl(authUrl, { code: 'gh-code' }));
    await rejection;
  });

  await t.test('a new attempt supersedes a stuck pending login', async () => {
    let googleUrl = '';
    const googlePromise = auth.googleSignIn((u) => { googleUrl = u; },
      { config: GOOGLE_CONFIG, fetchImpl: makeGoogleFetch() });
    const googleRejection = assert.rejects(googlePromise, /Google sign-in was cancelled/);
    await waitFor(() => googleUrl, 'google auth url');

    let githubUrl = '';
    await auth.githubStart((u) => { githubUrl = u; }, { fetchImpl: makeGithubFetch() });
    await googleRejection;
    await expectRefused(new URL(googleUrl).searchParams.get('redirect_uri'));

    const waitPromise = auth.githubWait();
    await fetch(callbackUrl(githubUrl, { code: 'gh-code' }));
    assert.equal((await waitPromise).provider, 'github');
  });

  await t.test('githubAuthorize without openExternal fails fast (MCP path)', async () => {
    await assert.rejects(
      githubAuthorize({ scope: 'read:user', fetchImpl: makeGithubFetch() }),
      /could not open your browser/,
    );
  });

  await t.test('fetchJsonWithTimeout bounds a stalled response body', async () => {
    const stalled = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) });
    await assert.rejects(
      fetchJsonWithTimeout(stalled, 'https://example.invalid/', {}, { timeoutMs: 50, label: 'Test sign-in' }),
      /Test sign-in timed out/,
    );
  });

  await t.test('loopback: mirror serves, close is idempotent, port refused after', async () => {
    const server = http.createServer((req, res) => res.end('ok'));
    const port = await new Promise((resolve) => listenLoopback(server, resolve));
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok');
    let ipv6Works = true;
    try {
      assert.equal(await (await fetch(`http://[::1]:${port}/`,
        { signal: AbortSignal.timeout(1000) })).text(), 'ok');
    } catch { ipv6Works = false; }
    const closes = [];
    await Promise.all([
      new Promise((r) => server.close(() => { closes.push(1); r(); })),
      new Promise((r) => server.close(() => { closes.push(2); r(); })),
    ]);
    assert.equal(closes.length, 2);
    server.close(); // third close: no throw
    await expectRefused(`http://127.0.0.1:${port}/`);
    if (ipv6Works) await expectRefused(`http://[::1]:${port}/`);
  });

  await t.test('loopback: close before listening never notifies or leaks', async () => {
    const server = http.createServer((req, res) => res.end('ok'));
    let notified = false;
    listenLoopback(server, () => { notified = true; });
    server.close();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(notified, false);
    assert.equal(server.address(), null);
  });

  await t.test('wiring: auth:cancel IPC, V.auth.cancel, workflow secret guard', () => {
    const root = path.join(__dirname, '..');
    const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8');
    const workflow = fs.readFileSync(path.join(root, 'docs/build-installer.yml.txt'), 'utf8');
    assert.ok(main.includes("ipcMain.handle('auth:cancel'"));
    assert.ok(preload.includes("cancel: () => ipcRenderer.invoke('auth:cancel')"));
    // Both Windows and Mac jobs must fail on empty Google secrets.
    assert.ok((workflow.match(/VERTEX_GOOGLE_CLIENT_ID secret is empty/g) || []).length >= 2);
    assert.ok((workflow.match(/VERTEX_GOOGLE_CLIENT_SECRET secret is empty/g) || []).length >= 2);
    assert.ok(workflow.includes('exit 1'));
  });
});

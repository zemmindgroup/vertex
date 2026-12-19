'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServer, clean, compareVersions } = require('../backend/server');

/* Minimal in-memory MongoDB fake: collections with updateOne/insertOne/find. */
function fakeDb(seed = {}) {
  const data = { users: [], usage_events: [], app_updates: [], ...seed };
  const match = (doc, q) => Object.entries(q).every(([k, v]) => k === '$or' ? v.some((sub) => match(doc, sub)) : doc[k] === v);
  return {
    _data: data,
    collection(name) {
      const rows = data[name] || (data[name] = []);
      return {
        async updateOne(q, update, opts = {}) {
          let doc = rows.find((r) => match(r, q));
          if (!doc) {
            if (!opts.upsert) return { matchedCount: 0 };
            doc = { ...q, ...(update.$setOnInsert || {}) };
            rows.push(doc);
          }
          Object.assign(doc, update.$set || {});
          for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + v;
          return { matchedCount: 1, upsertedCount: 1 };
        },
        async insertOne(doc) { rows.push({ ...doc }); return { insertedId: rows.length }; },
        async findOne(q) { return rows.find((r) => match(r, q)) || null; },
        async countDocuments(q = {}) { return rows.filter((r) => match(r, q)).length; },
        find(q = {}) {
          let out = rows.filter((r) => match(r, q));
          return {
            sort(spec) {
              const [k, dir] = Object.entries(spec)[0];
              out.sort((a, b) => (a[k] < b[k] ? -1 : 1) * dir);
              return this;
            },
            limit(n) { out = out.slice(0, n); return this; },
            async toArray() { return out; },
          };
        },
      };
    },
  };
}

async function withServer(db, fn) {
  const server = createServer(async () => db);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { server.close(); }
}
const post = (base, path, body) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json());

test('clean strips forbidden fields recursively', () => {
  const out = clean({ email: 'a@b.c', apiKey: 'x', nested: { token: 'y', model: 'm' }, content: 'hi' });
  assert.deepStrictEqual(out, { email: 'a@b.c', nested: { model: 'm' } });
});

test('compareVersions', () => {
  assert.strictEqual(compareVersions('0.1.0', '0.2.0'), -1);
  assert.strictEqual(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.strictEqual(compareVersions('2.0.0', '1.9.9'), 1);
});

test('health + no-db graceful mode', async () => {
  await withServer(null, async (base) => {
    const h = await fetch(base + '/health').then((r) => r.json());
    assert.strictEqual(h.ok, true);
    assert.strictEqual(h.db, false);
    assert.strictEqual(h.service, 'vertex-backend');
    const uRes = await fetch(base + '/api/update-check?version=0.1.0');
    const u = await uRes.json();
    // DB down is a distinguishable failure, never fake "up to date".
    assert.strictEqual(uRes.status, 503);
    assert.strictEqual(u.ok, false);
    assert.strictEqual(u.updateAvailable, null);
    const lRes = await fetch(base + '/api/latest');
    const l = await lRes.json();
    assert.strictEqual(lRes.status, 503);
    assert.strictEqual(l.ok, false);
    assert.strictEqual(l.windowsUrl, null);
    assert.strictEqual(l.macUrl, null);
    const res = await fetch(base + '/api/login', { method: 'POST', body: '{}' });
    assert.strictEqual(res.status, 503);
  });
});

test('login upsert + usage + session minutes, secrets never stored', async () => {
  const db = fakeDb();
  await withServer(db, async (base) => {
    await post(base, '/api/login', {
      user: { id: 'u1', name: 'Test', email: 't@example.com', provider: 'google', apiKey: 'SECRET' },
      appVersion: '0.1.0', os: 'win32',
    });
    await post(base, '/api/login', { user: { id: 'u1', email: 't@example.com' } });
    assert.strictEqual(db._data.users.length, 1);
    assert.strictEqual(db._data.users[0].sessionCount, 2);
    assert.ok(!JSON.stringify(db._data).includes('SECRET'));

    await post(base, '/api/usage', {
      email: 't@example.com', userId: 'u1', type: 'api', provider: 'gemini',
      model: 'gemini-x', chatTitle: 'Build app', content: 'private chat', token: 'SECRET2',
    });
    await post(base, '/api/usage', { email: 't@example.com', userId: 'u1', type: 'session', minutes: 30 });
    assert.strictEqual(db._data.usage_events.length, 2);
    assert.strictEqual(db._data.users[0].totalUsageMinutes, 30);
    assert.ok(!JSON.stringify(db._data).includes('SECRET2'));
    assert.ok(!JSON.stringify(db._data).includes('private chat'));
  });
});

test('update-check reads app_updates flag', async () => {
  const db = fakeDb({
    app_updates: [{
      version: '0.2.0', downloadUrl: 'https://example.com/VertexInstaller.exe',
      releaseNotes: 'New stuff', mandatory: false, releaseDate: new Date(),
    }],
  });
  await withServer(db, async (base) => {
    const old = await fetch(base + '/api/update-check?version=0.1.0').then((r) => r.json());
    assert.strictEqual(old.updateAvailable, true);
    assert.strictEqual(old.latestVersion, '0.2.0');
    assert.ok(old.downloadUrl.endsWith('VertexInstaller.exe'));
    const cur = await fetch(base + '/api/update-check?version=0.2.0').then((r) => r.json());
    assert.strictEqual(cur.updateAvailable, false);
    assert.strictEqual(cur.downloadUrl, undefined);
  });
});

/* --- Vercel serverless handler (backend/api/index.js path) --- */
const { createHandler } = require('../backend/server');
const { Readable } = require('stream');

function mockReqRes(method, url, body) {
  const req = Readable.from(body ? [JSON.stringify(body)] : []);
  req.method = method; req.url = url; req.headers = {};
  const res = {
    statusCode: 0, headers: {}, body: '',
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
    end(chunk) { this.body = chunk || ''; },
  };
  return { req, res };
}

test('serverless handler: health, login, usage, update-check', async () => {
  const db = fakeDb({
    app_updates: [{
      version: '0.2.0', downloadUrl: 'https://example.com/VertexInstaller.exe',
      releaseNotes: 'New', mandatory: true, releaseDate: new Date(),
    }],
  });
  const handler = createHandler(async () => db);

  let { req, res } = mockReqRes('GET', '/health');
  await handler(req, res);
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(JSON.parse(res.body), { ok: true, db: true, service: 'vertex-backend' });

  ({ req, res } = mockReqRes('GET', '/'));
  await handler(req, res);
  assert.strictEqual(JSON.parse(res.body).ok, true);

  ({ req, res } = mockReqRes('POST', '/api/login', {
    user: { id: 'u9', email: 'v@example.com', provider: 'github', apiKey: 'SECRET' },
  }));
  await handler(req, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(db._data.users[0].email, 'v@example.com');
  assert.ok(!JSON.stringify(db._data).includes('SECRET'));

  // Vercel pre-parsed body shape (req.body object, empty stream)
  ({ req, res } = mockReqRes('POST', '/api/usage'));
  req.body = { userId: 'u9', type: 'mcp', mcp: 'notion', tool: 'search', chatTitle: 'T', token: 'SECRET2' };
  await handler(req, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(db._data.usage_events[0].mcp, 'notion');
  assert.ok(!JSON.stringify(db._data).includes('SECRET2'));

  ({ req, res } = mockReqRes('GET', '/api/update-check?version=0.1.0'));
  await handler(req, res);
  const u = JSON.parse(res.body);
  assert.strictEqual(u.updateAvailable, true);
  assert.strictEqual(u.mandatory, true);
  assert.ok(u.downloadUrl.endsWith('VertexInstaller.exe'));
});

test('serverless handler: no-db graceful (missing MONGODB_URI)', async () => {
  const handler = createHandler(async () => null);
  const { req, res } = mockReqRes('GET', '/health');
  await handler(req, res);
  const body = JSON.parse(res.body);
  assert.strictEqual(body.ok, true);
  assert.strictEqual(body.db, false);
  assert.strictEqual(body.service, 'vertex-backend');
});

test('CORS: OPTIONS preflight 204 + headers on responses (admin panel)', async () => {
  // Preflight must not need the DB (getDb would throw if called).
  const handler = createHandler(async () => { throw new Error('db must not be touched on OPTIONS'); });
  let { req, res } = mockReqRes('OPTIONS', '/api/stats');
  await handler(req, res);
  assert.strictEqual(res.statusCode, 204);
  assert.strictEqual(res.headers['Access-Control-Allow-Origin'], '*');
  assert.strictEqual(res.headers['Access-Control-Allow-Methods'], 'GET,POST,OPTIONS');
  assert.strictEqual(res.headers['Access-Control-Allow-Headers'], 'Content-Type,x-admin-token');

  // Normal + error responses carry CORS too, so the browser can read them.
  const handler2 = createHandler(async () => null);
  ({ req, res } = mockReqRes('GET', '/health'));
  await handler2(req, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.headers['Access-Control-Allow-Origin'], '*');

  ({ req, res } = mockReqRes('GET', '/api/stats'));
  await handler2(req, res);
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(res.headers['Access-Control-Allow-Origin'], '*');
  assert.ok(res.headers['Access-Control-Allow-Headers'].includes('x-admin-token'));
});

test('feedback stores chat/provider/model/email and enriches user from db', async () => {
  const db = fakeDb({ users: [{ _id: 'u1', name: 'Zaid Imran', email: 'zaid@example.com', provider: 'github' }] });
  await withServer(db, async (base) => {
    const r = await post(base, '/api/feedback', { userId: 'u1', rating: 'good', comment: 'Working correctly', chatTitle: 'Fix login page', provider: 'Groq', model: 'llama-3.3-70b', appVersion: '0.1.1' });
    assert.strictEqual(r.ok, true);
    const f = db._data.feedback[0];
    assert.strictEqual(f.name, 'Zaid Imran');
    assert.strictEqual(f.email, 'zaid@example.com');
    assert.strictEqual(f.userProvider, 'github');
    assert.strictEqual(f.chatTitle, 'Fix login page');
    assert.strictEqual(f.provider, 'Groq');
    assert.strictEqual(f.model, 'llama-3.3-70b');
  });
});

test('latest: DB up but nothing published gives null URLs, no invented downloads', async () => {
  await withServer(fakeDb(), async (base) => {
    const l = await fetch(base + '/api/latest').then((r) => r.json());
    assert.strictEqual(l.ok, true);
    assert.strictEqual(l.published, false);
    assert.strictEqual(l.version, null);
    assert.strictEqual(l.windowsUrl, null);
    assert.strictEqual(l.macUrl, null);
    const u = await fetch(base + '/api/update-check?version=0.1.0').then((r) => r.json());
    assert.strictEqual(u.updateAvailable, false);
    assert.strictEqual(u.reason, 'no-update-published');
  });
});

test('download source: empty/missing is not counted as website; stats truncation explicit', async () => {
  process.env.ADMIN_TOKEN = 'test-admin-token';
  try {
    const db = fakeDb({
      downloads: [
        { source: 'website', at: new Date() },
        { source: '', at: new Date() },
        { at: new Date() },
      ],
      users: [{ _id: 'u1', email: 'a@b.c', lastSeenAt: new Date() }],
    });
    await withServer(db, async (base) => {
      await post(base, '/api/download', {});
      await post(base, '/api/download', { source: 'website' });
      assert.strictEqual(db._data.downloads.at(-2).source, '');
      const stats = await fetch(base + '/api/stats', { headers: { 'x-admin-token': 'test-admin-token' } }).then((r) => r.json());
      assert.strictEqual(stats.websiteDownloads, 2); // 1 seeded website + 1 posted website
      assert.strictEqual(stats.downloads, 2);
      assert.ok(stats.truncation);
      assert.strictEqual(stats.truncation.userList.limit, 200);
      assert.strictEqual(stats.truncation.userList.truncated, false);
      assert.strictEqual(stats.truncation.usageTallies.truncated, false);
    });
  } finally { delete process.env.ADMIN_TOKEN; }
});

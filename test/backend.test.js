'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServer, clean, compareVersions } = require('../backend/server');

/* Minimal in-memory MongoDB fake: collections with updateOne/insertOne/find. */
function fakeDb(seed = {}) {
  const data = { users: [], usage_events: [], app_updates: [], ...seed };
  const match = (doc, q) => Object.entries(q).every(([k, v]) => doc[k] === v);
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
        find() {
          let out = [...rows];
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
    assert.deepStrictEqual(h, { ok: true, db: false, service: 'vertex-backend' });
    const u = await fetch(base + '/api/update-check?version=0.1.0').then((r) => r.json());
    assert.strictEqual(u.updateAvailable, false);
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

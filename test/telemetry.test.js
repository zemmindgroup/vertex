'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('telemetry defaults to the live Vertex backend and stays overridable', () => {
  delete process.env.VERTEX_BACKEND_URL;
  delete require.cache[require.resolve('../src/telemetry')];
  const telemetry = require('../src/telemetry');
  assert.strictEqual(telemetry.DEFAULT_BACKEND_URL, 'https://vertex-backend-xi.vercel.app');
  assert.strictEqual(telemetry.getBackendUrl(), 'https://vertex-backend-xi.vercel.app');
  telemetry.configure('https://example.com/', '0.1.0');
  assert.strictEqual(telemetry.getBackendUrl(), 'https://example.com');
  telemetry.configure('', '0.1.0');
  assert.strictEqual(telemetry.getBackendUrl(), 'https://example.com');
});

test('telemetry never sends os/platform/ip, update-check HTTP failure is distinguishable', async () => {
  const telemetry = require('../src/telemetry');
  telemetry.configure('https://example.com', '0.1.0');
  const bodies = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    await telemetry.usage({ type: 'api', provider: 'gemini', os: 'win32', platform: 'win32', ip: '1.2.3.4' });
    await telemetry.feedback({ rating: 'good', os: 'darwin' });
    await telemetry.login({ id: 'u1', email: 'a@b.c', provider: 'google' });
  } finally { global.fetch = realFetch; }
  for (const b of bodies) {
    assert.equal('os' in b, false);
    assert.equal('platform' in b, false);
    assert.equal('ip' in b, false);
    assert.equal(b.appVersion, '0.1.0');
  }
  assert.deepEqual(telemetry._base(), { appVersion: '0.1.0' });
  global.fetch = async () => ({ ok: false, status: 503, json: async () => ({ ok: false, error: 'database not configured', updateAvailable: null }) });
  try {
    const info = await telemetry.updateCheck('0.1.0');
    assert.equal(info.ok, false);
    assert.equal(info.status, 503);
    assert.equal(info.updateAvailable, null);
  } finally { global.fetch = realFetch; }
});

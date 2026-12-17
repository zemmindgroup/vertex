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

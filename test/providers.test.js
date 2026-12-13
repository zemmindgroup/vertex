'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/providers');
const { createStore } = require('../src/store');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('openai-compatible chat request (Groq)', () => {
  const req = P.chatRequest({ id: 'groq' }, 'k', 'llama-3.3-70b-versatile', [{ role: 'user', content: 'hi' }]);
  assert.equal(req.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(req.headers.Authorization, 'Bearer k');
  assert.equal(req.body.model, 'llama-3.3-70b-versatile');
});

test('gemini request + parse', () => {
  const req = P.chatRequest({ id: 'gemini' }, 'k', 'gemini-2.5-flash', [
    { role: 'system', content: 'be brief' }, { role: 'user', content: 'salam' }]);
  assert.match(req.url, /models\/gemini-2\.5-flash:generateContent/);
  assert.equal(req.body.contents[0].parts[0].text, 'salam');
  assert.equal(P.parseChat({ id: 'gemini' }, { candidates: [{ content: { parts: [{ text: 'walaikum' }] } }] }), 'walaikum');
});

test('anthropic request + parse', () => {
  const req = P.chatRequest({ id: 'claude' }, 'k', 'claude-sonnet-4-5', [{ role: 'user', content: 'hi' }]);
  assert.equal(req.headers['x-api-key'], 'k');
  assert.equal(P.parseChat({ id: 'claude' }, { content: [{ type: 'text', text: 'hello' }] }), 'hello');
});

test('cohere + ollama parse', () => {
  assert.equal(P.parseChat({ id: 'cohere' }, { message: { content: [{ text: 'hi' }] } }), 'hi');
  assert.equal(P.parseChat({ id: 'ollama' }, { message: { content: 'hi' } }), 'hi');
  assert.equal(P.modelsRequest({ id: 'ollama' }, '').url, 'http://localhost:11434/api/tags');
});

test('custom provider base URL', () => {
  const req = P.chatRequest({ id: 'custom1', baseUrl: 'https://api.example.com/v1/' }, 'k', 'm', [{ role: 'user', content: 'x' }]);
  assert.equal(req.url, 'https://api.example.com/v1/chat/completions');
});

test('fetchModels with mocked fetch', async () => {
  const fake = async () => ({
    ok: true,
    text: async () => JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }),
  });
  const models = await P.fetchModels({ id: 'groq' }, 'k', fake);
  assert.equal(models[0].id, 'llama-3.3-70b-versatile');
});

test('chat error surfaces status', async () => {
  const fake = async () => ({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => '{"error":{"message":"bad key"}}' });
  await assert.rejects(() => P.chat({ id: 'openai' }, 'k', 'gpt-5', [{ role: 'user', content: 'x' }], fake), /401: bad key/);
});

test('store encrypts keys and never exposes them publicly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-store-'));
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('X' + s),
    decryptString: (b) => b.toString().slice(1),
  };
  const store = createStore(dir, fakeSafe);
  store.saveProvider('groq', { key: 'secret-key-123', connected: true, models: [{ id: 'm', name: 'M', on: true }] });
  assert.equal(store.getProviderKey('groq'), 'secret-key-123');
  const pub = store.getProvidersPublic().groq;
  assert.equal(pub.hasKey, true);
  assert.equal(JSON.stringify(pub).includes('secret'), false);
  const onDisk = fs.readFileSync(path.join(dir, 'vertex-settings.json'), 'utf8');
  assert.equal(onDisk.includes('secret-key-123'), false);
  // Reload from disk
  const store2 = createStore(dir, fakeSafe);
  assert.equal(store2.getProviderKey('groq'), 'secret-key-123');
});

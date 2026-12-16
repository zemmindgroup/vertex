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

test('transcribeWithGemini sends inline audio and parses verbatim text', async () => {
  const fake = async (url, opts) => {
    assert.match(url, /gemini-2\.5-flash:generateContent/);
    const body = JSON.parse(opts.body);
    assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'audio/wav');
    return {
      ok: true,
      text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'expo go mein run karo' }] } }] }),
    };
  };
  const out = await P.transcribeWithGemini('k', 'gemini-2.5-flash', 'UklGRg==', 'audio/wav', 'ur-Latn', fake);
  assert.equal(out, 'expo go mein run karo');
});

test('chatWithTools emits live narration via onThought before tool execution', async () => {
  let call = 0;
  const thoughts = [];
  const fake = async () => {
    call++;
    if (call === 1) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          candidates: [{ content: { parts: [
            { text: 'Pehle files check kar raha hoon.' },
            { functionCall: { name: 'list_files', args: {} } },
          ] } }],
        }),
      };
    }
    return {
      ok: true,
      text: async () => JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Sab files mil gayin.' }] } }],
      }),
    };
  };
  const tools = [{ name: 'list_files', description: 'list', inputSchema: { type: 'object', properties: {} } }];
  const reply = await P.chatWithTools(
    { id: 'gemini' }, 'k', 'gemini-2.5-flash', [{ role: 'user', content: 'check files' }],
    tools, async () => ({ text: 'app.js' }), fake, 5, undefined, (t) => thoughts.push(t),
  );
  assert.deepEqual(thoughts, ['Pehle files check kar raha hoon.']);
  assert.equal(reply, 'Sab files mil gayin.');
});

test('files.parseAttachment extracts PDF text + base64 and providers attach natively', () => {
  const zlib = require('zlib');
  const filesApi = require('../src/files');
  const streamData = zlib.deflateSync(Buffer.from('BT /F1 12 Tf (Hello Vertex PDF Report) Tj ET', 'latin1'));
  const pdfBuf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n', 'latin1'),
    streamData,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);
  const parsed = filesApi.parseAttachment({
    name: 'report.pdf', mimeType: 'application/pdf', base64: pdfBuf.toString('base64'),
  });
  assert.equal(parsed.kind, 'pdf');
  assert.equal(parsed.mimeType, 'application/pdf');
  assert.ok(parsed.base64.length > 20);
  assert.match(parsed.text, /Hello Vertex PDF Report/);

  const gem = P.chatRequest({ id: 'gemini' }, 'k', 'gemini-2.5-flash', [
    { role: 'user', content: 'What is in this PDF?', attachments: [parsed] },
  ]);
  const parts = gem.body.contents[0].parts;
  assert.ok(parts.some((p) => p.inlineData && p.inlineData.mimeType === 'application/pdf' && p.inlineData.data === parsed.base64));

  const claude = P.chatRequest({ id: 'claude' }, 'k', 'claude-sonnet-4-5', [
    { role: 'user', content: 'Read PDF', attachments: [parsed] },
  ]);
  assert.ok(claude.body.messages[0].content.some((b) => b.type === 'document' && b.source.media_type === 'application/pdf'));

  const oai = P.chatRequest({ id: 'openai' }, 'k', 'gpt-4o', [
    { role: 'user', content: 'Read PDF', attachments: [parsed] },
  ]);
  assert.match(oai.body.messages[0].content, /Hello Vertex PDF Report/);
});

test('network failure returns clear No internet connection error', async () => {
  const offlineFetch = async () => {
    const err = new TypeError('fetch failed');
    err.cause = Object.assign(new Error('getaddrinfo ENOTFOUND api.groq.com'), { code: 'ENOTFOUND' });
    throw err;
  };
  await assert.rejects(
    () => P.chat({ id: 'groq' }, 'k', 'llama-3.3-70b-versatile', [{ role: 'user', content: 'hi' }], offlineFetch),
    /No internet connection/i,
  );
  // Localhost (Ollama) errors keep local connection detail rather than claiming no internet.
  await assert.rejects(
    () => P.fetchModels({ id: 'ollama' }, '', async () => { throw new TypeError('fetch failed'); }),
    /fetch failed/i,
  );
});

test('transient 503 high-demand spikes are retried automatically and succeed', async () => {
  let tries = 0;
  const flakyFetch = async () => {
    tries++;
    if (tries < 3) {
      return { ok: false, status: 503, statusText: 'Service Unavailable', text: async () => JSON.stringify({ error: { message: 'High demand' } }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Recovered OK!' }] } }] }) };
  };
  const reply = await P.chat({ id: 'gemini' }, 'k', 'gemini-2.5-flash', [{ role: 'user', content: 'hi' }], flakyFetch);
  assert.equal(tries, 3);
  assert.equal(reply, 'Recovered OK!');
});

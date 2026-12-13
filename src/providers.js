'use strict';
/* Provider API layer. Vertex has no built-in AI: every call uses the
   user's own key (BYOK). Pure request builders are exported for tests. */

const OPENAI_COMPATIBLE = {
  groq: 'https://api.groq.com/openai/v1',
  openai: 'https://api.openai.com/v1',
  grok: 'https://api.x.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com/v1',
  mistral: 'https://api.mistral.ai/v1',
  together: 'https://api.together.xyz/v1',
  fireworks: 'https://api.fireworks.ai/inference/v1',
};

function baseUrl(provider) {
  if (provider.baseUrl) return provider.baseUrl.replace(/\/+$/, '');
  if (provider.id === 'ollama') return 'http://localhost:11434';
  if (provider.id === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta';
  if (provider.id === 'claude') return 'https://api.anthropic.com/v1';
  if (provider.id === 'cohere') return 'https://api.cohere.com/v2';
  return OPENAI_COMPATIBLE[provider.id] || '';
}
function kind(provider) {
  if (['gemini', 'claude', 'cohere', 'ollama'].includes(provider.id)) return provider.id;
  return 'openai-compatible';
}

function modelsRequest(provider, key) {
  const base = baseUrl(provider);
  switch (kind(provider)) {
    case 'gemini':
      return { url: `${base}/models?key=${encodeURIComponent(key || '')}`, headers: {} };
    case 'claude':
      return { url: `${base}/models`, headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } };
    case 'cohere':
      return { url: 'https://api.cohere.com/v1/models?page_size=100', headers: { Authorization: `Bearer ${key}` } };
    case 'ollama':
      return { url: `${base}/api/tags`, headers: {} };
    default:
      return { url: `${base}/models`, headers: key ? { Authorization: `Bearer ${key}` } : {} };
  }
}

function parseModels(provider, json) {
  let list = [];
  if (kind(provider) === 'gemini') {
    list = (json.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => ({ id: String(m.name || '').replace(/^models\//, ''), name: m.displayName || m.name }));
  } else if (kind(provider) === 'ollama') {
    list = (json.models || []).map((m) => ({ id: m.name, name: m.name }));
  } else {
    list = (json.data || json.models || []).map((m) => ({
      id: m.id || m.name,
      name: m.display_name || m.name || m.id,
    }));
  }
  return list.filter((m) => m.id).slice(0, 200);
}

function chatRequest(provider, key, model, messages) {
  const base = baseUrl(provider);
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const turns = messages.filter((m) => m.role !== 'system');
  switch (kind(provider)) {
    case 'gemini':
      return {
        url: `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key || '')}`,
        headers: { 'Content-Type': 'application/json' },
        body: {
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents: turns.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
        },
      };
    case 'claude':
      return {
        url: `${base}/messages`,
        headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: { model, max_tokens: 4096, system: system || undefined, messages: turns },
      };
    case 'cohere':
      return {
        url: `${base}/chat`,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: { model, messages },
      };
    case 'ollama':
      return {
        url: `${base}/api/chat`,
        headers: { 'Content-Type': 'application/json' },
        body: { model, messages, stream: false },
      };
    default:
      return {
        url: `${base}/chat/completions`,
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: { model, messages },
      };
  }
}

function parseChat(provider, json) {
  switch (kind(provider)) {
    case 'gemini': {
      const parts = json.candidates?.[0]?.content?.parts || [];
      return parts.map((p) => p.text || '').join('');
    }
    case 'claude':
      return (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    case 'cohere':
      return (json.message?.content || []).map((b) => b.text || '').join('') || json.text || '';
    case 'ollama':
      return json.message?.content || '';
    default:
      return json.choices?.[0]?.message?.content || '';
  }
}

async function callJson(fetchImpl, req, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(req.url, {
      method: req.body ? 'POST' : 'GET',
      headers: req.headers || {},
      body: req.body ? JSON.stringify(req.body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch { /* keep {} */ }
    if (!res.ok) {
      const msg = json.error?.message || json.message || text.slice(0, 300) || res.statusText;
      const err = new Error(`${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchModels(provider, key, fetchImpl = fetch) {
  const json = await callJson(fetchImpl, modelsRequest(provider, key), 30000);
  return parseModels(provider, json);
}

async function chat(provider, key, model, messages, fetchImpl = fetch) {
  const json = await callJson(fetchImpl, chatRequest(provider, key, model, messages));
  const text = parseChat(provider, json);
  if (!text) throw new Error('The provider returned an empty reply.');
  return text;
}


/* ------------------------- tool calling ------------------------- */
/* tools: [{name, description, inputSchema}] (already namespaced).
   executeTool(name, args) -> {text, isError} — approval happens there.
   Returns the model's final text after up to maxRounds tool rounds. */
function supportsTools(provider) {
  return ['openai-compatible', 'gemini', 'claude'].includes(kind(provider));
}

async function chatWithTools(provider, key, model, messages, tools, executeTool, fetchImpl = fetch, maxRounds = 8) {
  if (!tools || !tools.length || !supportsTools(provider)) {
    return chat(provider, key, model, messages, fetchImpl);
  }
  const base = baseUrl(provider);
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const turns = messages.filter((m) => m.role !== 'system');

  if (kind(provider) === 'gemini') {
    const contents = turns.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
    for (let round = 0; round <= maxRounds; round++) {
      const json = await callJson(fetchImpl, {
        url: `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key || '')}`,
        headers: { 'Content-Type': 'application/json' },
        body: {
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents,
          tools: [{ functionDeclarations: tools.map((t) => ({
            name: t.name, description: t.description, parameters: t.inputSchema,
          })) }],
        },
      });
      const parts = json.candidates?.[0]?.content?.parts || [];
      const calls = parts.filter((part) => part.functionCall);
      if (!calls.length || round === maxRounds) {
        const text = parts.map((part) => part.text || '').join('');
        if (text) return text;
        if (calls.length) throw new Error('Tool-call limit reached before the model finished.');
        throw new Error('The provider returned an empty reply.');
      }
      contents.push({ role: 'model', parts });
      const responses = [];
      for (const call of calls) {
        const fc = call.functionCall;
        const result = await executeTool(fc.name, fc.args || {});
        responses.push({ functionResponse: { name: fc.name, response: { result: result.text, isError: !!result.isError } } });
      }
      contents.push({ role: 'user', parts: responses });
    }
  }

  if (kind(provider) === 'claude') {
    const history = turns.map((m) => ({ role: m.role, content: m.content }));
    for (let round = 0; round <= maxRounds; round++) {
      const json = await callJson(fetchImpl, {
        url: `${base}/messages`,
        headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: {
          model, max_tokens: 4096, system: system || undefined, messages: history,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
        },
      });
      const blocks = json.content || [];
      const calls = blocks.filter((b) => b.type === 'tool_use');
      if (!calls.length || round === maxRounds) {
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
        if (text) return text;
        if (calls.length) throw new Error('Tool-call limit reached before the model finished.');
        throw new Error('The provider returned an empty reply.');
      }
      history.push({ role: 'assistant', content: blocks });
      const results = [];
      for (const call of calls) {
        const result = await executeTool(call.name, call.input || {});
        results.push({ type: 'tool_result', tool_use_id: call.id, content: result.text, is_error: !!result.isError });
      }
      history.push({ role: 'user', content: results });
    }
  }

  // OpenAI-compatible (OpenAI, Groq, Grok, OpenRouter, DeepSeek, …)
  const history = messages.map((m) => ({ role: m.role, content: m.content }));
  for (let round = 0; round <= maxRounds; round++) {
    const json = await callJson(fetchImpl, {
      url: `${base}/chat/completions`,
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: {
        model, messages: history,
        tools: tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
      },
    });
    const msg = json.choices?.[0]?.message || {};
    const calls = msg.tool_calls || [];
    if (!calls.length || round === maxRounds) {
      if (msg.content) return msg.content;
      if (calls.length) throw new Error('Tool-call limit reached before the model finished.');
      throw new Error('The provider returned an empty reply.');
    }
    history.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
      const result = await executeTool(call.function.name, args);
      history.push({ role: 'tool', tool_call_id: call.id, content: result.text });
    }
  }
  throw new Error('Tool-call limit reached.');
}

/* Voice transcription (record-first dictation). Engine order:
   1. Local whisper.cpp when a model binary is present (planned offline
      default — see src/voice.js; interface exists, model not bundled yet).
   2. User's Groq key -> whisper-large-v3-turbo.
   3. User's OpenAI key -> whisper-1.
   Web SpeechRecognition is intentionally NOT used in the desktop app. */
const WHISPER_ENDPOINTS = {
  groq: { url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo' },
  openai: { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' },
};

async function transcribeWithKey(providerId, key, audioBuffer, mimeType, language, fetchImpl = fetch) {
  const ep = WHISPER_ENDPOINTS[providerId];
  if (!ep) throw new Error(`No Whisper endpoint for ${providerId}`);
  const form = new FormData();
  const ext = (mimeType || '').includes('mp4') ? 'm4a' : (mimeType || '').includes('wav') ? 'wav' : 'webm';
  form.append('file', new Blob([audioBuffer], { type: mimeType || 'audio/webm' }), `dictation.${ext}`);
  form.append('model', ep.model);
  if (language && language !== 'ur-Latn') form.append('language', language.split('-')[0]);
  const res = await fetchImpl(ep.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status}: ${json.error?.message || 'Transcription failed'}`);
  return (json.text || '').trim();
}

module.exports = {
  OPENAI_COMPATIBLE, WHISPER_ENDPOINTS, baseUrl, kind,
  modelsRequest, parseModels, chatRequest, parseChat,
  fetchModels, chat, chatWithTools, supportsTools, transcribeWithKey,
};

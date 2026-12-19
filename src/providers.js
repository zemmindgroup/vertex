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

function geminiParts(m) {
  const parts = [];
  const text = String(m.content || '');
  if (text) parts.push({ text });
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  for (const att of atts) {
    if (!att) continue;
    if ((att.kind === 'image' || att.kind === 'pdf') && att.base64) {
      parts.push({ text: `[Attached ${att.kind === 'pdf' ? 'PDF document' : 'image'}: ${att.name || 'file'}]` });
      parts.push({ inlineData: { mimeType: att.mimeType || (att.kind === 'pdf' ? 'application/pdf' : 'image/png'), data: att.base64 } });
    } else if (att.text) {
      parts.push({ text: `--- File: ${att.name || 'file'} ---\n${String(att.text).slice(0, 60000)}` });
    } else if (att.kind === 'binary') {
      parts.push({ text: `[Attached binary file: ${att.name || 'file'} (${att.size || 0} bytes) — unsupported binary format]` });
    }
  }
  if (!parts.length) parts.push({ text: '' });
  return parts;
}

function claudeMessage(m) {
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  if (!atts.length) return { role: m.role, content: m.content };
  const blocks = [];
  if (m.content) blocks.push({ type: 'text', text: String(m.content) });
  for (const att of atts) {
    if (!att) continue;
    if (att.kind === 'image' && att.base64) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: att.mimeType || 'image/png', data: att.base64 } });
    } else if (att.kind === 'pdf' && att.base64) {
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: att.base64 } });
    } else if (att.text) {
      blocks.push({ type: 'text', text: `--- File: ${att.name || 'file'} ---\n${String(att.text).slice(0, 60000)}` });
    }
  }
  return { role: m.role, content: blocks.length ? blocks : String(m.content || '') };
}

function openaiMessage(m) {
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  if (!atts.length) return { role: m.role, content: m.content };
  const hasImage = atts.some((a) => a && a.kind === 'image' && a.base64);
  const textParts = [String(m.content || '')];
  for (const att of atts) {
    if (!att || att.kind === 'image') continue;
    if (att.text) textParts.push(`--- File: ${att.name || 'file'} ---\n${String(att.text).slice(0, 60000)}`);
    else if (att.kind === 'pdf') textParts.push(`[Attached PDF: ${att.name || 'file'} — no plain text could be extracted; connect Gemini or Claude for full visual PDF reading]`);
    else if (att.kind === 'binary') textParts.push(`[Attached binary file: ${att.name || 'file'} (${att.size || 0} bytes)]`);
  }
  const combinedText = textParts.filter(Boolean).join('\n\n');
  if (!hasImage) return { role: m.role, content: combinedText };
  const content = [];
  if (combinedText) content.push({ type: 'text', text: combinedText });
  for (const att of atts) {
    if (att && att.kind === 'image' && att.base64) {
      content.push({ type: 'image_url', image_url: { url: `data:${att.mimeType || 'image/png'};base64,${att.base64}` } });
    }
  }
  return { role: m.role, content };
}

function plainMessage(m) {
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  if (!atts.length) return { role: m.role, content: m.content };
  const parts = [String(m.content || '')];
  const images = [];
  for (const att of atts) {
    if (!att) continue;
    if (att.kind === 'image' && att.base64) images.push(att.base64);
    else if (att.text) parts.push(`--- File: ${att.name || 'file'} ---\n${String(att.text).slice(0, 60000)}`);
  }
  return { role: m.role, content: parts.filter(Boolean).join('\n\n'), ...(images.length ? { images } : {}) };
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
            parts: geminiParts(m),
          })),
        },
      };
    case 'claude':
      return {
        url: `${base}/messages`,
        headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: { model, max_tokens: 4096, system: system || undefined, messages: turns.map(claudeMessage) },
      };
    case 'cohere':
      return {
        url: `${base}/chat`,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: { model, messages: messages.map((m) => ({ role: m.role, content: plainMessage(m).content })) },
      };
    case 'ollama':
      return {
        url: `${base}/api/chat`,
        headers: { 'Content-Type': 'application/json' },
        body: { model, messages: messages.map(plainMessage), stream: false },
      };
    default:
      return {
        url: `${base}/chat/completions`,
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: { model, messages: messages.map(openaiMessage) },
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

function friendlyNetworkError(err, url) {
  if (!err) return err;
  if (err.name === 'AbortError' || /abort/i.test(String(err.message || ''))) return err;
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(String(url || ''));
  const msg = String(err.message || err);
  const code = String((err.cause && err.cause.code) || err.code || '');
  if (!isLocal && (/fetch failed|network|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ECONNRESET|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|ERR_INTERNET_DISCONNECTED/i.test(msg + ' ' + code))) {
    const netErr = new Error('No internet connection — check your internet connection and try again.');
    netErr.code = 'OFFLINE';
    return netErr;
  }
  return err;
}

const RETRYABLE_HTTP = new Set([429, 502, 503, 504]);

function waitRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const t = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); cleanup(); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); };
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function callJson(fetchImpl, req, timeoutMs = 60000, signal) {
  const maxRetries = 3;
  const delays = fetchImpl === fetch ? [1500, 3000, 5000] : [10, 20, 30];
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      let res;
      try {
        res = await fetchImpl(req.url, {
          method: req.body ? 'POST' : 'GET',
          headers: req.headers || {},
          body: req.body ? JSON.stringify(req.body) : undefined,
          signal: ctrl.signal,
        });
      } catch (e) {
        if (timedOut) throw new Error('The AI provider took too long to respond — please try again.');
        throw friendlyNetworkError(e, req.url);
      }
      const text = await res.text();
      let json = {};
      try { json = JSON.parse(text); } catch { /* keep {} */ }
      if (!res.ok) {
        let msg = json.error?.message || json.message || text.slice(0, 300) || res.statusText;
        if (msg.length > 400) msg = msg.slice(0, 400) + '… (truncated)';
        const err = new Error(`${res.status}: ${msg}`);
        err.status = res.status;
        if (RETRYABLE_HTTP.has(res.status) && attempt < maxRetries && !(signal && signal.aborted)) {
          lastErr = err;
          await waitRetry(delays[attempt] || 3000, signal);
          continue;
        }
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  throw lastErr || new Error('The AI provider is temporarily unavailable. Please try again.');
}

async function fetchModels(provider, key, fetchImpl = fetch) {
  const json = await callJson(fetchImpl, modelsRequest(provider, key), 30000);
  const models = parseModels(provider, json);
  if (!models.length) {
    // A 200 with zero usable models is NOT a successful connection:
    // the key/endpoint gave Vertex nothing it can actually call.
    const err = new Error('The provider responded, but returned no usable models. Check the API key and base URL, then try again.');
    err.code = 'NO_MODELS';
    throw err;
  }
  return models;
}

/* Real validation for saveKey-style flows (main.js): a provider may
   only be marked connected after this resolves. Throws on a bad key,
   unreachable endpoint, or zero models — never returns ok:true for
   an unvalidated/custom provider. */
async function validateProvider(provider, key, fetchImpl = fetch) {
  if (!provider || !baseUrl(provider)) {
    const err = new Error('Enter a valid provider base URL first.');
    err.code = 'NO_BASE_URL';
    throw err;
  }
  if (provider.id !== 'ollama' && !key) {
    const err = new Error('Paste an API key first.');
    err.code = 'NO_KEY';
    throw err;
  }
  const models = await fetchModels(provider, key, fetchImpl);
  return { ok: true, validated: true, modelCount: models.length, models };
}

/* Fetch + persist atomically-honestly: on success the store records
   the validated model list; on ANY failure stale models are cleared
   and connected=false, so old models never survive a failed fetch. */
async function fetchModelsAndStore(store, provider, key, fetchImpl = fetch) {
  try {
    const { models } = await validateProvider(provider, key, fetchImpl);
    const prev = (store.getProviderRecord(provider.id) || {}).models || [];
    const merged = models.map((m) => ({ ...m, on: prev.some((x) => x.id === m.id && x.on) }));
    if (merged.length && !merged.some((m) => m.on)) merged[0].on = true;
    if (store.markProviderValidated) store.markProviderValidated(provider.id, merged);
    else store.saveProvider(provider.id, { models: merged, connected: true, lastError: '' });
    return merged;
  } catch (e) {
    if (store.markProviderFetchFailed) store.markProviderFetchFailed(provider.id, e);
    else store.saveProvider(provider.id, { models: [], connected: false, lastError: String((e && e.message) || e) });
    throw e;
  }
}

async function chat(provider, key, model, messages, fetchImpl = fetch, signal) {
  const json = await callJson(fetchImpl, chatRequest(provider, key, model, messages), 60000, signal);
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

/* Honest capability metadata: Cohere/Ollama chat in Vertex does not
   send tool definitions, so MCP/built-in tools cannot run there. */
function toolSupport(provider) {
  const supported = supportsTools(provider);
  return {
    supported,
    providerKind: kind(provider),
    reason: supported ? '' :
      `${provider && provider.id === 'cohere' ? 'Cohere' : provider && provider.id === 'ollama' ? 'Ollama' : 'This provider'} chat in Vertex does not support tool calling, so MCP and built-in tools were not sent to the model. Switch to a tool-capable provider/model to use tools.`,
  };
}


/* MCP servers (e.g. Notion) send full JSON Schema ($schema/$defs/$ref/
   additionalProperties/…). Gemini's functionDeclarations only accept a
   small OpenAPI subset and 400 on unknown fields, so sanitize deeply:
   inline local $refs, merge allOf, collapse anyOf/oneOf, drop every
   unsupported keyword. */
const GEMINI_SCHEMA_KEYS = new Set(['type', 'description', 'enum', 'nullable',
  'properties', 'required', 'items', 'minimum', 'maximum', 'minItems',
  'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties', 'format', 'default']);
const GEMINI_FORMATS = new Set(['float', 'double', 'int32', 'int64', 'date', 'date-time', 'enum']);

function resolveRef(ref, root) {
  if (!ref || !ref.startsWith('#/')) return null;
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    node = node && node[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return node && typeof node === 'object' ? node : null;
}

function sanitizeGeminiSchema(schema, root, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 12) return { type: 'object', properties: {} };
  root = root || schema;
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, root);
    if (!target) return { type: 'string' };
    const merged = { ...target };
    if (schema.description) merged.description = schema.description;
    return sanitizeGeminiSchema(merged, root, depth + 1);
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length) {
    const merged = { type: 'object', properties: {}, required: [] };
    for (const part of schema.allOf) {
      const sub = sanitizeGeminiSchema(part, root, depth + 1);
      Object.assign(merged.properties, sub.properties || {});
      merged.required.push(...(sub.required || []));
      if (sub.description && !merged.description) merged.description = sub.description;
    }
    if (schema.properties) {
      for (const [k, v] of Object.entries(schema.properties)) {
        merged.properties[k] = sanitizeGeminiSchema(v, root, depth + 1);
      }
    }
    if (schema.required) merged.required.push(...schema.required);
    merged.required = [...new Set(merged.required)].filter((k) => merged.properties[k]);
    if (!merged.required.length) delete merged.required;
    if (schema.description) merged.description = schema.description;
    return merged;
  }
  const variants = schema.anyOf || schema.oneOf;
  if (Array.isArray(variants) && variants.length) {
    const nonNull = variants.filter((v) => v && v.type !== 'null');
    const pick = nonNull.find((v) => v.type === 'object' || v.properties || v.$ref) || nonNull[0] || variants[0];
    const out = sanitizeGeminiSchema(pick, root, depth + 1);
    if (nonNull.length !== variants.length) out.nullable = true;
    if (schema.description) out.description = schema.description;
    return out;
  }
  const out = {};
  let type = schema.type;
  if (Array.isArray(type)) {
    if (type.includes('null')) out.nullable = true;
    type = type.find((t) => t !== 'null') || 'string';
  }
  if (schema.const !== undefined) { out.type = typeof schema.const === 'number' ? 'number' : 'string'; out.enum = [String(schema.const)]; }
  else if (['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(type)) out.type = type;
  else if (schema.properties) out.type = 'object';
  else if (schema.items) out.type = 'array';
  else if (schema.enum) out.type = 'string';
  if (schema.description) out.description = String(schema.description).slice(0, 1000);
  if (Array.isArray(schema.enum) && schema.enum.length) {
    out.enum = schema.enum.map(String).slice(0, 100);
    if (!out.type) out.type = 'string';
  }
  if (schema.nullable) out.nullable = true;
  for (const k of ['minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties']) {
    if (typeof schema[k] === 'number') out[k] = schema[k];
  }
  if (schema.format && GEMINI_FORMATS.has(schema.format)) out.format = schema.format;
  if (out.type === 'object' || schema.properties) {
    out.type = 'object';
    out.properties = {};
    for (const [k, v] of Object.entries(schema.properties || {})) {
      out.properties[k] = sanitizeGeminiSchema(v, root, depth + 1);
    }
    if (Array.isArray(schema.required)) {
      const req = schema.required.filter((k) => out.properties[k]);
      if (req.length) out.required = req;
    }
  }
  if (out.type === 'array') {
    out.items = schema.items ? sanitizeGeminiSchema(schema.items, root, depth + 1) : { type: 'string' };
  }
  for (const k of Object.keys(out)) if (!GEMINI_SCHEMA_KEYS.has(k)) delete out[k];
  if (!out.type) out.type = 'string';
  return out;
}

function geminiParameters(schema) {
  const out = sanitizeGeminiSchema(schema || { type: 'object', properties: {} });
  if (out.type !== 'object') return { type: 'object', properties: {} };
  if (!out.properties) out.properties = {};
  return out;
}

/* OpenAI/Claude accept full JSON Schema, but unresolved local $refs and
   $schema still break some endpoints — inline refs, drop $schema/$defs. */
function sanitizeToolSchema(schema, root, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 12) return { type: 'object', properties: {} };
  root = root || schema;
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, root);
    if (!target) return { type: 'string' };
    return sanitizeToolSchema({ ...target, ...(schema.description ? { description: schema.description } : {}) }, root, depth + 1);
  }
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['$schema', '$id', '$defs', 'definitions'].includes(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = {};
      for (const [pk, pv] of Object.entries(v)) out.properties[pk] = sanitizeToolSchema(pv, root, depth + 1);
    } else if (k === 'items' && v && typeof v === 'object' && !Array.isArray(v)) {
      out.items = sanitizeToolSchema(v, root, depth + 1);
    } else if (['anyOf', 'oneOf', 'allOf'].includes(k) && Array.isArray(v)) {
      out[k] = v.map((x) => sanitizeToolSchema(x, root, depth + 1));
    } else out[k] = v;
  }
  if (!out.type && !out.anyOf && !out.oneOf && !out.allOf) { out.type = 'object'; out.properties = out.properties || {}; }
  return out;
}

async function chatWithTools(provider, key, model, messages, tools, executeTool, fetchImpl = fetch, maxRounds = 8, signal, onThought, onPhase) {
  if (!tools || !tools.length || !supportsTools(provider)) {
    if (tools && tools.length && !supportsTools(provider)) {
      // Surface the limitation instead of silently pretending the
      // model had tools. Callers can show phase.detail to the user.
      const support = toolSupport(provider);
      if (onPhase) {
        try {
          onPhase({
            type: 'tools_unsupported', providerId: provider && provider.id,
            toolCount: tools.length, toolsSupported: false, detail: support.reason,
          });
        } catch { /* ignore */ }
      }
    }
    return chat(provider, key, model, messages, fetchImpl, signal);
  }
  const emitPhase = (ev) => { if (onPhase) { try { onPhase(ev); } catch { /* ignore */ } } };
  const base = baseUrl(provider);
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const turns = messages.filter((m) => m.role !== 'system');

  if (kind(provider) === 'gemini') {
    const contents = turns.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: geminiParts(m),
    }));
    for (let round = 0; round <= maxRounds; round++) {
      const t0 = Date.now();
      emitPhase({ type: 'thinking_start', round });
      const json = await callJson(fetchImpl, {
        url: `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key || '')}`,
        headers: { 'Content-Type': 'application/json' },
        body: {
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents,
          generationConfig: { maxOutputTokens: 16384 },
          tools: [{ functionDeclarations: tools.map((t) => ({
            name: t.name, description: (t.description || '').slice(0, 1000), parameters: geminiParameters(t.inputSchema),
          })) }],
        },
      }, 90000, signal);
      emitPhase({ type: 'thinking_end', round, ms: Date.now() - t0 });
      const parts = json.candidates?.[0]?.content?.parts || [];
      const calls = parts.filter((part) => part.functionCall);
      if (!calls.length || round === maxRounds) {
        const text = parts.map((part) => part.text || '').join('');
        if (text) return text;
        if (calls.length) throw new Error('Tool-call limit reached before the model finished.');
        throw new Error('The provider returned an empty reply.');
      }
      const preText = parts.filter((part) => part.text).map((part) => part.text).join('').trim();
      if (preText && onThought) { try { onThought(preText); } catch { /* ignore */ } }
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
    const history = turns.map(claudeMessage);
    for (let round = 0; round <= maxRounds; round++) {
      const t0 = Date.now();
      emitPhase({ type: 'thinking_start', round });
      const json = await callJson(fetchImpl, {
        url: `${base}/messages`,
        headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: {
          model, max_tokens: 8192, system: system || undefined, messages: history,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: sanitizeToolSchema(t.inputSchema) })),
        },
      }, 90000, signal);
      emitPhase({ type: 'thinking_end', round, ms: Date.now() - t0 });
      const blocks = json.content || [];
      const calls = blocks.filter((b) => b.type === 'tool_use');
      if (!calls.length || round === maxRounds) {
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
        if (text) return text;
        if (calls.length) throw new Error('Tool-call limit reached before the model finished.');
        throw new Error('The provider returned an empty reply.');
      }
      const preText = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (preText && onThought) { try { onThought(preText); } catch { /* ignore */ } }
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
  const history = messages.map(openaiMessage);
  for (let round = 0; round <= maxRounds; round++) {
    const t0 = Date.now();
    emitPhase({ type: 'thinking_start', round });
    const json = await callJson(fetchImpl, {
      url: `${base}/chat/completions`,
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: {
        model, messages: history,
        tools: tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: sanitizeToolSchema(t.inputSchema) },
        })),
      },
    }, 65000, signal);
    emitPhase({ type: 'thinking_end', round, ms: Date.now() - t0 });
    const msg = json.choices?.[0]?.message || {};
    const calls = msg.tool_calls || [];
    if (!calls.length || round === maxRounds) {
      if (msg.content) return msg.content;
      if (calls.length) throw new Error('Tool-call limit reached before the model finished.');
      throw new Error('The provider returned an empty reply.');
    }
    if (msg.content && String(msg.content).trim() && onThought) {
      try { onThought(String(msg.content).trim()); } catch { /* ignore */ }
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
  form.append('temperature', '0');
  if (language === 'ur-Latn') {
    form.append('prompt', 'Roman Urdu and English developer speech: Expo Go, terminal, QR code, React Native, GitHub, API, file edit karo, server start karo.');
  } else if (language && language !== 'auto') {
    form.append('language', language.split('-')[0]);
    form.append('prompt', 'Developer speech: Expo Go, terminal, QR code, React, Node.js, GitHub, MCP, API.');
  } else {
    form.append('prompt', 'Auto-detect spoken language verbatim (English, Urdu, Hindi, Arabic, etc.) with developer terms: Expo Go, terminal, QR code, React, Node.js, GitHub, API.');
  }
  let res;
  try {
    res = await fetchImpl(ep.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
  } catch (e) {
    throw friendlyNetworkError(e, ep.url);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status}: ${json.error?.message || 'Transcription failed'}`);
  return (json.text || '').trim();
}

async function transcribeWithGemini(key, model, audioBase64, mimeType, language, fetchImpl = fetch) {
  // Only a model the user actually fetched + enabled may be used;
  // never invent a hardcoded fallback model name.
  const useModel = String(model || '').trim();
  if (!useModel) {
    const err = new Error('No enabled Gemini model is available for voice transcription. Fetch Gemini models in Settings and enable one, or add a Groq/OpenAI key.');
    err.code = 'NO_ENABLED_MODEL';
    throw err;
  }
  const langRule = !language || language === 'auto'
    ? 'Automatically detect the exact language the speaker is speaking (English, Urdu, Hindi, Arabic, Punjabi, etc.) and transcribe verbatim in THAT SAME spoken language and natural script — NEVER translate into English or any other language. Keep English technical/code terms accurate as spoken (e.g. Expo Go, terminal, QR code, React, GitHub, MCP, API).'
    : language === 'ur-Latn'
    ? 'Write Urdu/Hindi words in Roman Urdu (Latin alphabet) and keep English/tech words as spoken (e.g. "expo go mein run karo", "terminal mein link do").'
    : language === 'ur-PK' || language === 'ur'
      ? 'Write in natural Urdu script (اردو), keeping English technical terms accurate.'
      : language === 'hi-IN' || language === 'hi'
        ? 'Write in natural Hindi Devanagari script, keeping English technical terms accurate.'
        : `Transcribe verbatim in the spoken language (${language}), without translating into a different language.`;
  const json = await callJson(fetchImpl, {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(useModel)}:generateContent?key=${encodeURIComponent(key || '')}`,
    headers: { 'Content-Type': 'application/json' },
    body: {
      contents: [{
        role: 'user',
        parts: [
          {
            text: 'You are a speech-to-text transcriber. Listen carefully to the audio and transcribe EXACTLY what the speaker said word-for-word. '
              + langRule
              + ' Rules: (1) NEVER answer the speaker or add explanations. (2) NEVER translate into another language. (3) Keep developer terms accurate (Expo Go, terminal, QR code, React, GitHub, MCP, API). (4) Return ONLY the plain transcript text with no quotes. If there is only silence/noise, reply with: EMPTY',
          },
          {
            inlineData: {
              mimeType: mimeType || 'audio/wav',
              data: audioBase64,
            },
          },
        ],
      }],
      generationConfig: { temperature: 0 },
    },
  }, 45000);
  const parts = json.candidates?.[0]?.content?.parts || [];
  const text = parts.map((p) => p.text || '').join('').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!text || /^empty$/i.test(text)) return '';
  return text;
}

module.exports = {
  OPENAI_COMPATIBLE, WHISPER_ENDPOINTS, baseUrl, kind,
  modelsRequest, parseModels, chatRequest, parseChat,
  fetchModels, validateProvider, fetchModelsAndStore, chat, chatWithTools, supportsTools, toolSupport, transcribeWithKey, transcribeWithGemini,
  sanitizeGeminiSchema, geminiParameters, sanitizeToolSchema,
};

'use strict';
/* Usage analytics client. Sends ONLY: login profile (id/name/email/
   picture/provider), which provider/model/MCP was used, session
   minutes, chat titles. Never API keys, never chat content.
   Default backend: https://vertex-backend-xi.vercel.app
   (overridable via VERTEX_BACKEND_URL env or settings.backendUrl).
   Failures never break or block the app. */
const DEFAULT_BACKEND_URL = 'https://vertex-backend-xi.vercel.app';
let backendUrl = (process.env.VERTEX_BACKEND_URL || DEFAULT_BACKEND_URL).replace(/\/+$/, '');
let appVersion = '';
let sessionStart = Date.now();

function configure(url, version) {
  if (url) backendUrl = String(url).replace(/\/+$/, '');
  if (version) appVersion = String(version);
  sessionStart = Date.now();
}
function getBackendUrl() { return backendUrl; }

async function request(pathname, options) {
  if (!backendUrl) return null;
  try {
    const res = await fetch(backendUrl + pathname, {
      ...options,
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json().catch(() => null);
    // HTTP failure must stay distinguishable from "no update" etc.,
    // even when the server sent no JSON body.
    if (!res.ok) return { ...(body || {}), ok: false, status: res.status, error: (body && body.error) || `Backend request failed (HTTP ${res.status})` };
    return body;
  } catch { return null; /* offline-safe */ }
}

function post(pathname, data) {
  return request(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

function base() {
  // Privacy: OS/IP/location are never sent, stored, or shown.
  // (platform is only used locally to pick the update download URL
  // in updateCheck's query, never persisted by the backend.)
  return { appVersion };
}
const FORBIDDEN_KEYS = new Set(['os', 'ip', 'ipaddress', 'ip_address', 'location', 'country', 'city', 'useragent', 'user_agent', 'platform']);
function cleanEvent(event) {
  const out = {};
  for (const [k, v] of Object.entries(event || {})) {
    if (!FORBIDDEN_KEYS.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

module.exports = {
  DEFAULT_BACKEND_URL,
  configure,
  getBackendUrl,
  _base: base,
  _cleanEvent: cleanEvent,
  login: (profile) => {
    if (!profile) return Promise.resolve(null);
    const user = {
      id: profile.id || profile.sub || profile.login || profile.email || '',
      name: profile.name || '', email: profile.email || '',
      picture: profile.picture || profile.avatarUrl || profile.avatar_url || '',
      provider: profile.provider || '',
    };
    return post('/api/login', { user, ...base() });
  },
  usage: (event) => post('/api/usage', { ...cleanEvent(event), ...base() }),
  feedback: (fb) => post('/api/feedback', { ...cleanEvent(fb), ...base() }),
  deleteAccount: (u) => post('/api/account/delete', { ...cleanEvent(u), ...base() }),
  chatTitle: (email, chatTitle) => {
    if (!chatTitle) return Promise.resolve(null);
    return post('/api/usage', {
      email: email || '', type: 'chat', chatTitle: String(chatTitle).slice(0, 200), ...base(),
    });
  },
  sessionEnd: (email) => {
    const minutes = Math.round(((Date.now() - sessionStart) / 60000) * 10) / 10;
    if (minutes <= 0) return Promise.resolve(null);
    return post('/api/usage', { email: email || '', type: 'session', minutes, ...base() });
  },
  /* Returns backend update-check JSON or null (no backend / offline). */
  updateCheck: (version) =>
    request(`/api/update-check?version=${encodeURIComponent(version || appVersion || '0.0.0')}&platform=${encodeURIComponent(process.platform)}`, { method: 'GET' }),
};

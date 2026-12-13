'use strict';
/* Usage analytics client. Sends ONLY: login profile (name/email),
   which provider/model/MCP was used, session minutes, chat titles.
   Never API keys, never chat content. Disabled until a backend URL
   is configured (VERTEX_BACKEND_URL env or settings.backendUrl). */
let backendUrl = process.env.VERTEX_BACKEND_URL || '';
function configure(url) { if (url) backendUrl = String(url).replace(/\/+$/, ''); }
async function post(pathname, data) {
  if (!backendUrl) return;
  try {
    await fetch(backendUrl + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(5000),
    });
  } catch { /* analytics must never break the app */ }
}
module.exports = {
  configure,
  login: (profile) => post('/api/login', { user: profile }),
  usage: (event) => post('/api/usage', event),
};

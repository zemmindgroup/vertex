'use strict';
/* Vertex backend: user info + usage analytics only.
   NEVER receives API keys or chat content. Chats stay on the user's
   computer; only chat titles may be sent. MongoDB connection string
   comes from the MONGODB_URI environment variable on the host —
   it is never inside the desktop app. */
const http = require('http');
const { MongoClient } = require('mongodb');

const uri = process.env.MONGODB_URI;
if (!uri) { console.error('MONGODB_URI env var missing'); process.exit(1); }
const client = new MongoClient(uri);
let db;
async function ready() {
  if (!db) { await client.connect(); db = client.db(process.env.MONGODB_DB || 'vertex'); }
  return db;
}
function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
const FORBIDDEN = ['apiKey', 'api_key', 'key', 'secret', 'password', 'content', 'messages', 'token'];
function clean(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN.includes(k)) continue;
    out[k] = typeof v === 'string' ? v.slice(0, 500) : v;
  }
  return out;
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/health') return send(res, 200, { ok: true });
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');
        const database = await ready();
        if (req.url === '/api/login') {
          const user = clean(data.user);
          if (!user.email) return send(res, 400, { error: 'email required' });
          await database.collection('users').updateOne(
            { email: user.email },
            { $set: { ...user, lastLoginAt: new Date() }, $setOnInsert: { firstLoginAt: new Date() } },
            { upsert: true });
          return send(res, 200, { ok: true });
        }
        if (req.url === '/api/usage') {
          // { email, type: 'api'|'mcp'|'session', provider, model, mcp, minutes, chatTitle }
          const ev = clean(data);
          if (!ev.email || !ev.type) return send(res, 400, { error: 'email and type required' });
          await database.collection('usage_events').insertOne({ ...ev, at: new Date() });
          return send(res, 200, { ok: true });
        }
        return send(res, 404, { error: 'not found' });
      } catch (e) { return send(res, 500, { error: String(e.message || e) }); }
    });
  } catch (e) { return send(res, 500, { error: String(e.message || e) }); }
});
server.listen(process.env.PORT || 3000, () => console.log('Vertex backend listening'));

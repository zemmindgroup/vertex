'use strict';
/* Vertex backend: analytics + update flag only.
   NEVER receives API keys or chat content. Chats stay on the user's
   computer; only chat titles may be sent. MongoDB connection string
   comes from MONGODB_URI on the host — never inside the desktop app,
   never committed to GitHub. */
const http = require('http');

const FORBIDDEN = new Set([
  'apikey', 'api_key', 'key', 'secret', 'password', 'passwd', 'content',
  'messages', 'message', 'token', 'access_token', 'refresh_token',
  'authorization', 'credential', 'credentials', 'prompt', 'code',
]);

function clean(value, depth = 0) {
  if (depth > 4) return undefined;
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => clean(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN.has(k.toLowerCase())) continue;
      const c = clean(v, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

function compareVersions(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  // Vercel's Node runtime may pre-parse JSON bodies into req.body.
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return Promise.resolve(req.body);
    try { return Promise.resolve(req.body ? JSON.parse(req.body) : {}); }
    catch { return Promise.reject(new Error('invalid JSON')); }
  }
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 65536) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/* getDb: async () => db|null. Injectable for tests (in-memory fake).
   handleRequest is shared by the long-running server (local/Render)
   and the Vercel serverless function (backend/api/index.js). */
async function handleRequest(req, res, getDb) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const db = await getDb().catch(() => null);

      if ((url.pathname === '/health' || url.pathname === '/') && req.method === 'GET') {
        return send(res, 200, { ok: true, db: !!db, service: 'vertex-backend', ...(db ? {} : { dbError: global.__vertexDbError || (process.env.MONGODB_URI ? 'connect failed' : 'MONGODB_URI not set') }) });
      }

      if (url.pathname === '/api/update-check' && req.method === 'GET') {
        const current = url.searchParams.get('version') || '0.0.0';
        if (!db) return send(res, 200, { ok: true, db: false, updateAvailable: false, currentVersion: current });
        const latest = await db.collection('app_updates')
          .find({}).sort({ releaseDate: -1 }).limit(1).toArray()
          .then((r) => r[0] || null).catch(() => null);
        if (!latest || !latest.version || !latest.downloadUrl) {
          return send(res, 200, { ok: true, db: true, updateAvailable: false, currentVersion: current });
        }
        const updateAvailable = compareVersions(current, latest.version) < 0;
        return send(res, 200, {
          ok: true, db: true, updateAvailable, currentVersion: current,
          latestVersion: String(latest.version),
          downloadUrl: updateAvailable ? String(latest.downloadUrl) : undefined,
          releaseNotes: latest.releaseNotes ? String(latest.releaseNotes).slice(0, 2000) : '',
          mandatory: !!latest.mandatory,
          releaseDate: latest.releaseDate || null,
        });
      }

      if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
      const data = clean(await readBody(req)) || {};
      if (!db) return send(res, 503, { error: 'database not configured' });

      if (url.pathname === '/api/login') {
        const user = clean(data.user) || {};
        const id = user.id || user.email;
        if (!id) return send(res, 400, { error: 'user id or email required' });
        const now = new Date();
        await db.collection('users').updateOne(
          { _id: String(id) },
          {
            $set: {
              name: user.name || '', email: user.email || '',
              picture: user.picture || user.avatarUrl || '',
              provider: user.provider || data.provider || '',
              appVersion: data.appVersion || user.appVersion || '',
              os: data.os || user.os || '', lastSeenAt: now, lastLoginAt: now,
            },
            $setOnInsert: { firstSeenAt: now, totalUsageMinutes: 0 },
            $inc: { sessionCount: 1 },
          },
          { upsert: true });
        return send(res, 200, { ok: true });
      }

      if (url.pathname === '/api/usage') {
        if (!data.type) return send(res, 400, { error: 'type required' });
        const ev = {
          userId: data.userId || data.email || '',
          email: data.email || '', type: String(data.type).slice(0, 40),
          provider: data.provider || '', model: data.model || '',
          mcp: data.mcp || '', tool: data.tool || '',
          chatTitle: data.chatTitle ? String(data.chatTitle).slice(0, 200) : '',
          minutes: Math.max(0, Math.min(100000, Number(data.minutes) || 0)),
          appVersion: data.appVersion || '', at: new Date(),
        };
        await db.collection('usage_events').insertOne(ev);
        if (ev.minutes > 0 && (ev.userId || ev.email)) {
          await db.collection('users').updateOne(
            { _id: String(ev.userId || ev.email) },
            { $inc: { totalUsageMinutes: ev.minutes }, $set: { lastSeenAt: new Date() } },
            { upsert: true }).catch(() => {});
        }
        return send(res, 200, { ok: true });
      }

      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: String((e && e.message) || e) });
    }
}

function createServer(getDb) {
  return http.createServer((req, res) => handleRequest(req, res, getDb));
}

/* Serverless handler factory: (req, res) => Promise<void>. */
function createHandler(getDb) {
  return (req, res) => handleRequest(req, res, getDb);
}

async function connectDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  return client.db(process.env.MONGODB_DB || 'vertex');
}

/* Cached across warm serverless invocations (global survives reuse). */
function getDbCached() {
  if (!global.__vertexDbPromise) {
    global.__vertexDbPromise = connectDb().catch((e) => {
      console.error('MongoDB connect failed:', e.message); global.__vertexDbError = String(e.message).slice(0, 300);
      global.__vertexDbPromise = null;
      return null;
    });
  }
  return global.__vertexDbPromise;
}

if (require.main === module) {
  const getDb = getDbCached;
  const port = process.env.PORT || 3000;
  createServer(getDb).listen(port, () => {
    console.log(`Vertex backend listening on ${port} (db: ${process.env.MONGODB_URI ? 'configured' : 'not configured'})`);
  });
}

/* Vercel picks this file as the root entrypoint ("Using server.js as
   the root entrypoint"), so the module itself must be the request
   handler. Named helpers are attached for tests / api/index.js.
   Listening only happens when run directly (node server.js). */
const handler = createHandler(getDbCached);
handler.createServer = createServer;
handler.createHandler = createHandler;
handler.handleRequest = handleRequest;
handler.getDbCached = getDbCached;
handler.clean = clean;
handler.compareVersions = compareVersions;
module.exports = handler;

'use strict';
/* Real MCP (Model Context Protocol) client for Vertex.
 *
 * Two transports:
 *  - stdio: spawn a local MCP server (usually via npx), newline-delimited
 *    JSON-RPC on stdin/stdout.
 *  - streamable HTTP: POST JSON-RPC to a remote endpoint, JSON or SSE
 *    responses, Mcp-Session-Id, and OAuth 2.1 (discovery + dynamic client
 *    registration + PKCE loopback in the system browser) on 401.
 *
 * A server is only ever reported "connected" after initialize AND
 * tools/list succeed against the real server. Tokens / connection
 * strings are stored encrypted via the store, never hardcoded.
 */
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const path = require('path');

const PROTOCOL_VERSION = '2025-03-26';
const CLIENT_INFO = { name: 'Vertex', version: '0.1.0' };

/* ------------------------------------------------------------------ */
/* Catalog: design extension id -> real server definition.
   kind: 'stdio' | 'http' | 'builtin'
   secret: { label, placeholder, env } -> user must enter a value in-app
           (connection string / API key); stored encrypted.
   Entries with no definition here stay visible in the design catalog
   but connect() fails with a clear, honest error.                    */
/* ------------------------------------------------------------------ */
const REMOTE = {
  github: 'https://api.githubcopilot.com/mcp/',
  notion: 'https://mcp.notion.com/mcp',
  linear: 'https://mcp.linear.app/mcp',
  stripe: 'https://mcp.stripe.com',
  sentry: 'https://mcp.sentry.dev/mcp',
  figma: 'https://mcp.figma.com/mcp',
  vercel: 'https://mcp.vercel.com',
  cloudflare: 'https://mcp.cloudflare.com/mcp',
  supabase: 'https://mcp.supabase.com/mcp',
  atlassian: 'https://mcp.atlassian.com/v1/mcp',
  jira: 'https://mcp.atlassian.com/v1/mcp',
  wisprflow: 'https://api.wisprflow.ai/connect/mcp',
  slack: 'https://mcp.slack.com/mcp',
  canva: 'https://mcp.canva.com/mcp',
  invideo: 'https://mcp.invideo.io/mcp',
  klingai: 'https://mcp.klingai.com/mcp',
  mobbin: 'https://mcp.mobbin.com/mcp',
  anydo: 'https://mcp.any.do/mcp',
  clickup: 'https://mcp.clickup.com/mcp',
  docusign: 'https://mcp.docusign.com/mcp',
  dropbox: 'https://mcp.dropbox.com/mcp',
  granola: 'https://mcp.granola.ai/mcp',
  netlify: 'https://netlify-mcp.netlify.app/mcp',
  railway: 'https://mcp.railway.com/mcp',
  wix: 'https://mcp.wix.com/mcp',
  arizeax: 'https://mcp.arize.com/mcp',
  auth0: 'https://mcp.auth0.com/mcp',
  base44: 'https://mcp.base44.com/mcp',
  betterstack: 'https://mcp.betterstack.com/mcp',
  browserbase: 'https://mcp.browserbase.com/mcp',
  clerk: 'https://mcp.clerk.com/mcp',
  bigin: 'https://mcp.bigin.com/mcp',
  databricks: 'https://mcp.databricks.com/mcp',
  intercom: 'https://mcp.intercom.com/mcp',
  semrush: 'https://mcp.semrush.com/mcp',
  n8n: 'https://mcp.n8n.io/mcp',
  aiven: 'https://mcp.aiven.io/mcp',
  hostinger: 'https://mcp.hostinger.com/mcp',
  namecheap: 'https://mcp.namecheap.com/mcp',
  godaddy: 'https://mcp.godaddy.com/mcp',
  hostgator: 'https://mcp.hostgator.com/mcp',
  bluehost: 'https://mcp.bluehost.com/mcp',
  digitalocean: 'https://mcp.digitalocean.com/mcp',
  vultr: 'https://mcp.vultr.com/mcp',
  linode: 'https://mcp.linode.com/mcp',
  render: 'https://mcp.render.com/mcp',
  heroku: 'https://mcp.heroku.com/mcp',
  cpanel: 'https://mcp.cpanel.net/mcp',
  googledocs: 'https://mcp.googleapis.com/docs',
  googlesheets: 'https://mcp.googleapis.com/sheets',
  googleslides: 'https://mcp.googleapis.com/slides',
  googledrive: 'https://mcp.googleapis.com/drive',
  googlecalendar: 'https://mcp.googleapis.com/calendar',
  gmail: 'https://mcp.googleapis.com/gmail',
  looker: 'https://mcp.googleapis.com/looker',
};

function catalogEntry(id, ctx) {
  const project = ctx.projectPath || ctx.homeDir || '.';
  switch (id) {
    case 'filesystem':
      return { kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', project] };
    case 'memory':
      return {
        kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'],
        env: { MEMORY_FILE_PATH: path.join(ctx.dataDir || '.', 'vertex-memory.jsonl') },
      };
    case 'sequentialthinking':
      return { kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] };
    case 'fetch':
      return { kind: 'builtin' };
    case 'chromedevtools':
      return { kind: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] };
    case 'puppeteer':
      return { kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-puppeteer'] };
    case 'firebase':
      // Official Firebase MCP server ships inside firebase-tools.
      // Tools that touch a project need `firebase login` on this computer;
      // the server itself reports that error honestly when called.
      return { kind: 'stdio', command: 'npx', args: ['-y', 'firebase-tools@latest', 'mcp'], cwd: project };
    case 'mongodb':
      return {
        kind: 'stdio', command: 'npx', args: ['-y', 'mongodb-mcp-server'],
        secret: { label: 'MongoDB connection string', placeholder: 'mongodb+srv://user:password@cluster.mongodb.net/', env: 'MDB_MCP_CONNECTION_STRING' },
      };
    case 'postgresql':
      return {
        kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres', '{secret}'],
        secret: { label: 'PostgreSQL connection string', placeholder: 'postgresql://user:password@host:5432/dbname' },
      };
    case 'sqlite':
      return {
        kind: 'stdio', command: 'uvx', args: ['mcp-server-sqlite', '--db-path', '{secret}'],
        secret: { label: 'SQLite database file path', placeholder: 'C:\\path\\to\\database.db' },
      };
    case 'brave':
      return {
        kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-brave-search'],
        secret: { label: 'Brave Search API key', placeholder: 'BSA…', env: 'BRAVE_API_KEY' },
      };
    case 'gitlab':
      return { kind: 'http', url: 'https://gitlab.com/api/v4/mcp' };
    default:
      if (REMOTE[id]) return { kind: 'http', url: REMOTE[id] };
      return null;
  }
}

/* ------------------------- JSON-RPC helpers ------------------------ */
function rpcError(err) {
  const e = new Error(err && err.message ? err.message : 'MCP server error');
  e.code = err && err.code;
  return e;
}

/* Parse one SSE payload (text/event-stream) into JSON-RPC messages. */
function parseSse(text) {
  const out = [];
  for (const block of String(text).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('\n');
    if (!data) continue;
    try { out.push(JSON.parse(data)); } catch { /* ignore keep-alives */ }
  }
  return out;
}

/* --------------------------- stdio client -------------------------- */
class StdioClient {
  constructor(def, secretValue) {
    this.def = def;
    this.secretValue = secretValue || '';
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderrTail = '';
    this.proc = null;
  }

  spawnArgs() {
    return (this.def.args || []).map((a) => (a === '{secret}' ? this.secretValue : a));
  }

  start() {
    const env = { ...process.env, ...(this.def.env || {}) };
    if (this.def.secret && this.def.secret.env && this.secretValue) {
      env[this.def.secret.env] = this.secretValue;
    }
    const cmd = this.def.command;
    const args = this.spawnArgs();
    if (process.platform === 'win32') {
      // npx/uvx are .cmd shims on Windows; go through cmd.exe.
      this.proc = spawn('cmd.exe', ['/c', cmd, ...args], {
        cwd: this.def.cwd || undefined, env, windowsHide: true,
      });
    } else {
      this.proc = spawn(cmd, args, { cwd: this.def.cwd || undefined, env });
    }
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this.onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });
    this.proc.on('error', (err) => this.failAll(new Error(
      `Could not start MCP server (${cmd}): ${err.message}. ` +
      (cmd === 'npx' ? 'Node.js must be installed on this computer.' : ''))));
    this.proc.on('exit', (code) => {
      this.failAll(new Error(
        `MCP server exited (code ${code}).` +
        (this.stderrTail ? ' ' + this.stderrTail.trim().split('\n').slice(-3).join(' ') : '')));
    });
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(rpcError(msg.error)); else resolve(msg.result);
      }
      // Server-initiated requests/notifications (ping, roots/list, …):
      if (msg.method && msg.id !== undefined) {
        this.sendRaw({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Not supported by Vertex' } });
      }
    }
  }

  failAll(err) {
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
  }

  sendRaw(obj) {
    if (this.proc && this.proc.stdin.writable) this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  request(method, params, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.sendRaw({ jsonrpc: '2.0', id, method, params: params || {} });
    });
  }

  notify(method, params) {
    this.sendRaw({ jsonrpc: '2.0', method, params: params || {} });
  }

  async initialize() {
    this.start();
    // First npx run downloads the package, so allow generous time.
    const result = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    }, 180000);
    this.notify('notifications/initialized');
    return result;
  }

  async listTools() {
    const result = await this.request('tools/list', {}, 60000);
    return (result && result.tools) || [];
  }

  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args || {} }, 180000);
  }

  close() {
    try { if (this.proc) this.proc.kill(); } catch { /* noop */ }
    this.proc = null;
  }
}

/* --------------------------- HTTP client --------------------------- */
function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

class HttpClient {
  constructor(def, opts) {
    this.url = def.url;
    this.store = opts.store;
    this.id = opts.id;
    this.openExternal = opts.openExternal;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.sessionId = null;
    this.nextId = 1;
    const saved = this.store ? this.store.getMcpSecret(this.id) : null;
    this.oauth = (saved && saved.oauth) || null; // {accessToken, refreshToken, clientId, tokenEndpoint, expiresAt}
  }

  saveOauth() {
    if (this.store) this.store.saveMcp(this.id, { secret: { oauth: this.oauth } });
  }

  async rawRequest(body, timeoutMs = 60000) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.oauth && this.oauth.accessToken) headers.Authorization = `Bearer ${this.oauth.accessToken}`;
    const res = await this.fetchImpl(this.url, {
      method: 'POST', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const sid = res.headers.get && res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    return res;
  }

  async rpc(method, params, timeoutMs) {
    const id = this.nextId++;
    let res = await this.rawRequest({ jsonrpc: '2.0', id, method, params: params || {} }, timeoutMs);
    if (res.status === 401) {
      await this.authorize(res);
      res = await this.rawRequest({ jsonrpc: '2.0', id, method, params: params || {} }, timeoutMs);
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('This MCP server refused authorization. It may need a pre-registered OAuth client or an API key — Vertex could not connect it automatically.');
    }
    const text = await res.text();
    const ctype = (res.headers.get && res.headers.get('content-type')) || '';
    let msg = null;
    if (ctype.includes('text/event-stream')) {
      msg = parseSse(text).find((m) => m.id === id) || parseSse(text)[0] || null;
    } else if (text) {
      try { msg = JSON.parse(text); } catch { /* fall through */ }
    }
    if (!res.ok) {
      throw new Error(`MCP server error ${res.status}: ${(msg && msg.error && msg.error.message) || text.slice(0, 200)}`);
    }
    if (!msg) throw new Error('MCP server returned an empty response.');
    if (msg.error) throw rpcError(msg.error);
    return msg.result;
  }

  async notify(method, params) {
    try {
      await this.rawRequest({ jsonrpc: '2.0', method, params: params || {} }, 15000);
    } catch { /* notifications are best-effort */ }
  }

  /* OAuth 2.1: discovery -> dynamic registration -> PKCE loopback. */
  async authorize(firstRes) {
    const wwwAuth = (firstRes.headers.get && firstRes.headers.get('www-authenticate')) || '';
    const metaMatch = /resource_metadata="?([^",]+)"?/.exec(wwwAuth);
    let authServer = null;
    let scopes = '';
    if (metaMatch) {
      const prm = await (await this.fetchImpl(metaMatch[1])).json().catch(() => ({}));
      authServer = (prm.authorization_servers || [])[0];
      scopes = (prm.scopes_supported || []).join(' ');
    }
    if (!authServer) {
      const origin = new URL(this.url).origin;
      authServer = origin;
    }
    let meta = null;
    for (const suffix of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
      try {
        const r = await this.fetchImpl(authServer.replace(/\/+$/, '') + suffix);
        if (r.ok) { meta = await r.json(); break; }
      } catch { /* try next */ }
    }
    if (!meta || !meta.authorization_endpoint || !meta.token_endpoint) {
      throw new Error('This MCP server needs OAuth but does not publish authorization metadata Vertex can use. It likely needs a pre-registered client or API key.');
    }

    // Loopback listener first so the redirect URI is known for registration.
    const state = b64url(crypto.randomBytes(16));
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const { code, redirectUri } = await new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://localhost');
        const page = (title, msg) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#09090B;color:#F4F4F5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div></body></html>`);
        };
        if (u.searchParams.get('error')) {
          page('Connection cancelled', 'You can close this tab and return to Vertex.');
          server.close();
          reject(new Error('MCP authorization was cancelled.'));
          return;
        }
        const got = u.searchParams.get('code');
        if (!got) { page('Vertex', 'Waiting for authorization…'); return; }
        if (u.searchParams.get('state') !== state) {
          page('Connection failed', 'Security check failed. Try again from Vertex.');
          server.close();
          reject(new Error('MCP authorization security check failed.'));
          return;
        }
        page('Connected to Vertex', 'You can close this tab and return to the app.');
        const port = server.address().port;
        server.close();
        resolve({ code: got, redirectUri: `http://localhost:${port}/callback` });
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', async () => {
        try {
          const port = server.address().port;
          const redirect = `http://localhost:${port}/callback`;
          let clientId = this.oauth && this.oauth.clientId;
          if (!clientId) {
            if (!meta.registration_endpoint) {
              server.close();
              reject(new Error('This MCP server does not support automatic client registration. It needs a pre-registered OAuth client — Vertex cannot connect it yet.'));
              return;
            }
            const reg = await this.fetchImpl(meta.registration_endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                client_name: 'Vertex',
                redirect_uris: [redirect],
                grant_types: ['authorization_code', 'refresh_token'],
                response_types: ['code'],
                token_endpoint_auth_method: 'none',
              }),
            });
            const regJson = await reg.json().catch(() => ({}));
            if (!reg.ok || !regJson.client_id) {
              server.close();
              reject(new Error('MCP client registration was refused by this service (' + reg.status + '). It may need a pre-registered OAuth client.'));
              return;
            }
            clientId = regJson.client_id;
            this.oauth = { ...(this.oauth || {}), clientId };
          }
          this._pendingClientId = clientId;
          this._pendingVerifier = verifier;
          const authUrl = meta.authorization_endpoint + '?' + new URLSearchParams({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: redirect,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            state,
            resource: this.url,
            ...(scopes ? { scope: scopes } : {}),
          }).toString();
          this.openExternal(authUrl);
        } catch (e) {
          try { server.close(); } catch { /* noop */ }
          reject(e);
        }
      });
      setTimeout(() => {
        try { server.close(); } catch { /* noop */ }
        reject(new Error('MCP authorization timed out. Please try connecting again.'));
      }, 3 * 60 * 1000).unref();
    });

    const tokenRes = await this.fetchImpl(meta.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: this._pendingClientId,
        code_verifier: this._pendingVerifier,
        resource: this.url,
      }).toString(),
    });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.access_token) {
      throw new Error('MCP token exchange failed: ' + (tokens.error_description || tokens.error || tokenRes.status));
    }
    this.oauth = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || '',
      clientId: this._pendingClientId,
      tokenEndpoint: meta.token_endpoint,
      expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0,
    };
    this.saveOauth();
  }

  async initialize() {
    const result = await this.rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    }, 60000);
    await this.notify('notifications/initialized');
    return result;
  }

  async listTools() {
    const result = await this.rpc('tools/list', {}, 60000);
    return (result && result.tools) || [];
  }

  async callTool(name, args) {
    return this.rpc('tools/call', { name, arguments: args || {} }, 180000);
  }

  close() { this.sessionId = null; }
}

/* ------------------------- built-in fetch -------------------------- */
/* The official fetch server is a Python package; Vertex ships an
   equivalent real tool in-process so Fetch works with no install. */
const BUILTIN_TOOLS = [{
  name: 'fetch',
  description: 'Fetch a URL and return its content as clean text/markdown.',
  inputSchema: {
    type: 'object',
    properties: { url: { type: 'string', description: 'URL to fetch' } },
    required: ['url'],
  },
}];

async function builtinCall(name, args) {
  if (name !== 'fetch') throw new Error('Unknown built-in tool: ' + name);
  const url = String((args && args.url) || '');
  if (!/^https?:\/\//i.test(url)) throw new Error('fetch needs an http(s) URL.');
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Vertex/0.1.0' },
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  const clean = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim().slice(0, 20000);
  return { content: [{ type: 'text', text: `HTTP ${res.status} ${url}\n\n${clean}` }], isError: !res.ok };
}

/* ----------------------------- manager ----------------------------- */
function createMcpManager(opts) {
  const store = opts.store;
  const openExternal = opts.openExternal;
  const clients = new Map(); // id -> {client, tools, def}
  const connecting = new Map();

  function ctx() {
    return {
      projectPath: store.getProjectPath(),
      homeDir: opts.homeDir,
      dataDir: opts.dataDir,
    };
  }

  function definitionFor(id) {
    const rec = store.getMcpRecord(id);
    if (rec.custom) {
      if (rec.custom.type === 'remote') return { kind: 'http', url: rec.custom.url };
      const parts = String(rec.custom.command || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return null;
      return { kind: 'stdio', command: parts[0], args: parts.slice(1) };
    }
    return catalogEntry(id, ctx());
  }

  async function connect(id, connectOpts = {}) {
    if (clients.has(id)) {
      return { ok: true, toolCount: clients.get(id).tools.length, tools: toolNames(id) };
    }
    if (connecting.has(id)) return connecting.get(id);
    const run = (async () => {
      const def = definitionFor(id);
      if (!def) {
        throw new Error('No official MCP server is configured in Vertex for this service yet. Add it as a custom MCP server if you have its command or URL.');
      }
      let secretValue = connectOpts.secret || '';
      const savedSecret = store.getMcpSecret(id);
      if (!secretValue && savedSecret && savedSecret.value) secretValue = savedSecret.value;
      if (def.secret && !secretValue) {
        const err = new Error(`This MCP server needs your ${def.secret.label}.`);
        err.needsSecret = def.secret;
        throw err;
      }
      let client;
      let tools;
      if (def.kind === 'builtin') {
        client = { builtin: true, close() {} };
        tools = BUILTIN_TOOLS;
      } else if (def.kind === 'stdio') {
        client = new StdioClient(def, secretValue);
        try {
          await client.initialize();
          tools = await client.listTools();
        } catch (e) {
          client.close();
          throw e;
        }
      } else {
        client = new HttpClient(def, { store, id, openExternal });
        await client.initialize();
        tools = await client.listTools();
      }
      clients.set(id, { client, tools, def });
      const patch = {
        connected: true,
        enabled: true,
        tools: tools.map((t) => t.name),
        lastError: '',
      };
      if (def.secret && secretValue) patch.secret = { value: secretValue };
      store.saveMcp(id, patch);
      return { ok: true, toolCount: tools.length, tools: tools.map((t) => t.name) };
    })();
    connecting.set(id, run);
    try {
      return await run;
    } catch (e) {
      store.saveMcp(id, { connected: false, lastError: String(e.message || e) });
      throw e;
    } finally {
      connecting.delete(id);
    }
  }

  function disconnect(id) {
    const entry = clients.get(id);
    if (entry) { try { entry.client.close(); } catch { /* noop */ } clients.delete(id); }
    store.saveMcp(id, { connected: false, tools: [] });
    return { ok: true };
  }

  function toolNames(id) {
    const entry = clients.get(id);
    return entry ? entry.tools.map((t) => t.name) : [];
  }

  function status() {
    const out = {};
    const records = store.getMcpRecords();
    for (const id of Object.keys(records)) {
      const live = clients.get(id);
      out[id] = {
        connected: !!live,
        connecting: connecting.has(id),
        enabled: records[id].enabled !== false,
        tools: live ? live.tools.map((t) => t.name) : [],
        toolCount: live ? live.tools.length : 0,
        hasSecret: !!records[id].secretEnc,
        custom: records[id].custom || null,
        lastError: records[id].lastError || '',
      };
    }
    for (const [id, entry] of clients) {
      if (!out[id]) out[id] = { connected: true, connecting: false, enabled: true, tools: entry.tools.map((t) => t.name), toolCount: entry.tools.length };
    }
    return out;
  }

  /* Tools offered to the model, namespaced so servers can't collide. */
  function allTools() {
    const out = [];
    for (const [id, entry] of clients) {
      const rec = store.getMcpRecord(id);
      if (rec.enabled === false) continue;
      for (const t of entry.tools) {
        out.push({
          serverId: id,
          toolName: t.name,
          name: `mcp__${id}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
          description: `[${id}] ${t.description || t.name}`,
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
        });
      }
    }
    return out;
  }

  async function callTool(namespacedName, args) {
    const tool = allTools().find((t) => t.name === namespacedName);
    if (!tool) throw new Error('MCP tool is not connected: ' + namespacedName);
    const entry = clients.get(tool.serverId);
    let result;
    if (entry.def.kind === 'builtin') result = await builtinCall(tool.toolName, args);
    else result = await entry.client.callTool(tool.toolName, args);
    const text = ((result && result.content) || [])
      .map((c) => (c.type === 'text' ? c.text : JSON.stringify(c)))
      .join('\n')
      .slice(0, 30000);
    return { serverId: tool.serverId, toolName: tool.toolName, text: text || '(empty result)', isError: !!(result && result.isError) };
  }

  /* On app start: reconnect what was connected before, verify with
     tools/list. Failures are recorded, never shown as connected. */
  async function reconnectAll() {
    const records = store.getMcpRecords();
    const ids = Object.keys(records).filter((id) => records[id].connected);
    await Promise.allSettled(ids.map((id) => connect(id)));
    return status();
  }

  function addCustom(id, custom) {
    store.saveMcp(id, { custom, connected: false, enabled: true, tools: [] });
  }

  /* Kill local servers on quit WITHOUT forgetting they were connected,
     so reconnectAll() can restore them next launch. */
  function closeAll() {
    for (const entry of clients.values()) { try { entry.client.close(); } catch { /* noop */ } }
    clients.clear();
  }

  return { connect, disconnect, status, allTools, callTool, reconnectAll, addCustom, definitionFor, closeAll };
}

module.exports = {
  createMcpManager, catalogEntry, parseSse, StdioClient, HttpClient,
  PROTOCOL_VERSION, REMOTE,
};

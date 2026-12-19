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
const { spawn, spawnSync } = require('child_process');
const http = require('http');
const { listenLoopback } = require('./loopback');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { installPlugin, removePluginFiles, explainMcpError, PluginError } = require('./mcp-plugin');
const { openExternalChecked } = require('./github-oauth');

const PROTOCOL_VERSION = '2025-03-26';
/* Client version comes from package.json (single source of truth,
   currently 0.1.1) — never a separately hardcoded copy. */
let APP_VERSION = '';
try { APP_VERSION = String(require('../package.json').version || ''); } catch { APP_VERSION = ''; }
const CLIENT_INFO = { name: 'Vertex', version: APP_VERSION };
const USER_AGENT = APP_VERSION ? `Vertex/${APP_VERSION}` : 'Vertex';
const GITHUB_MCP_CLIENT_ID = (process.env.VERTEX_GITHUB_CLIENT_ID || 'Ov23liiaKQ6o90Zkl9PY').trim();
const GITHUB_PERMISSIONS_URL = `https://github.com/settings/connections/applications/${GITHUB_MCP_CLIENT_ID}`;

/* Only genuinely connectable MCPs are listed: built-in, local npx packages,
   or remote servers with real published OAuth endpoints. Guessed/mock
   endpoints were removed (2026-12-17) — do not re-add unverified ones. */
const FREE_MCP_IDS = [
  'github',
  'fetch',
  'filesystem',
  'memory',
  'sequentialthinking',
  'chromedevtools',
  'puppeteer',
  'notion',
  'linear',
  'figma',
  'supabase',
  'vercel',
  'cloudflare',
  'sentry',
  'netlify',
  'atlassian',
  'canva',
  'stripe',
  'gmail',
  'googledrive',
  'googledocs',
  'googlesheets',
  'googlecalendar',
  'googleslides',
  'googletasks',
  'googlecontacts',
  'hostinger',
  'firebase',
  'playwright',
  'context7',
  'slack',
  'dropbox',
  'shopify',
  'wordpress',
  'zapier',
  'mongodb',
  'postgresql',
];

/* ------------------------------------------------------------------ */
/* Catalog: design extension id -> real server definition.
   kind: 'stdio' | 'http' | 'builtin'
   secret: { label, placeholder, env } -> user must enter a value in-app
           (connection string / API key); stored encrypted.
   Entries with no definition here stay visible in the design catalog
   but connect() fails with a clear, honest error.                    */
/* ------------------------------------------------------------------ */
const REMOTE = {
  notion: 'https://mcp.notion.com/mcp',
  linear: 'https://mcp.linear.app/mcp',
  stripe: 'https://mcp.stripe.com',
  sentry: 'https://mcp.sentry.dev/mcp',
  figma: 'https://mcp.figma.com/mcp',
  vercel: 'https://mcp.vercel.com',
  cloudflare: 'https://mcp.cloudflare.com/mcp',
  supabase: 'https://mcp.supabase.com/mcp',
  atlassian: 'https://mcp.atlassian.com/v2/mcp',
  canva: 'https://mcp.canva.com/mcp',
  netlify: 'https://mcp.netlify.com/mcp',
  // Official Hostinger remote MCP: browser OAuth sign-in, no API key.
  hostinger: 'https://mcp.hostinger.com',
  // Context7's OAuth endpoint (the plain /mcp endpoint is API-key based).
  context7: 'https://mcp.context7.com/mcp/oauth',
  // Official Slack remote MCP. Slack does not support dynamic client
  // registration and only allows directory-published/internal Slack
  // apps, so Vertex connects with the user's own Slack token instead
  // of pretending a browser sign-in can work (see catalogEntry).
  slack: 'https://mcp.slack.com/mcp',
  // Official Dropbox remote MCP (beta): browser OAuth sign-in, with an
  // access-token fallback because Dropbox only allows dynamic client
  // registration for a curated list of clients.
  dropbox: 'https://mcp.dropbox.com/mcp',
  // Official WordPress.com MCP: OAuth 2.1 + dynamic client registration.
  wordpress: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1',
  // Official Zapier MCP: OAuth sign-in with dynamic client registration.
  zapier: 'https://mcp.zapier.com/api/v1/connect',
};

/* Google Workspace official remote MCP servers (GA 2026-11-24).
   One server per product; sign-in is Google OAuth with Vertex's own
   OAuth client (same client as Google sign-in, from google-oauth.json /
   VERTEX_GOOGLE_CLIENT_ID+SECRET). Vertex uses the /mcp/v1self endpoint
   because it shows its own approval card instead of MCP form
   elicitation; People API only exposes /mcp/v1. Scopes are Google's
   documented per-server scopes. The Google Cloud project must have the
   product + MCP APIs enabled, these scopes on the consent screen, the
   client marked "Use this client for an AI-powered agent", and test
   users added while the app is unverified — otherwise Google itself
   refuses sign-in and that error is shown honestly. */
const GOOGLE_SCOPE = (n) => `https://www.googleapis.com/auth/${n}`;
const GOOGLE_SERVERS = {
  gmail: {
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    scopes: ['gmail.readonly', 'gmail.compose', 'gmail.modify'],
  },
  googledrive: {
    url: 'https://drivemcp.googleapis.com/mcp/v1self',
    scopes: ['drive.readonly', 'drive.file'],
  },
  googledocs: {
    url: 'https://docsmcp.googleapis.com/mcp/v1self',
    scopes: ['drive.readonly', 'drive.file', 'documents.readonly', 'documents'],
  },
  googlesheets: {
    url: 'https://sheetsmcp.googleapis.com/mcp/v1self',
    scopes: ['drive.readonly', 'drive.file', 'spreadsheets.readonly', 'spreadsheets'],
  },
  googleslides: {
    url: 'https://slidesmcp.googleapis.com/mcp/v1self',
    scopes: ['drive.readonly', 'drive.file', 'presentations.readonly', 'presentations'],
  },
  googlecalendar: {
    url: 'https://calendarmcp.googleapis.com/mcp/v1self',
    scopes: ['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'calendar.events'],
  },
  googletasks: {
    url: 'https://tasksmcp.googleapis.com/mcp/v1self',
    scopes: ['tasks.readonly', 'tasks'],
  },
  googlecontacts: {
    url: 'https://people.googleapis.com/mcp/v1',
    scopes: ['directory.readonly', 'userinfo.profile', 'contacts.readonly'],
  },
};


/* Puppeteer's npm package downloads its own ~280MB Chrome on first
   npx install. On a slow connection that blew the 180s initialize
   timeout, the loader spun forever and no browser/login ever opened
   (Puppeteer is local — there is no login at all). If Chrome/Edge is
   already installed, skip that download entirely and point Puppeteer
   at the system browser, so Connect finishes in seconds. */
function findSystemBrowser(ctx = {}) {
  const platform = ctx.platform || process.platform;
  const env = ctx.env || process.env;
  const exists = ctx.existsSync || fs.existsSync;
  const candidates = [];
  if (ctx.browserPath) candidates.push(ctx.browserPath);
  if (env.VERTEX_CHROME_PATH) candidates.push(env.VERTEX_CHROME_PATH);
  if (env.PUPPETEER_EXECUTABLE_PATH) candidates.push(env.PUPPETEER_EXECUTABLE_PATH);
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      candidates.push(path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    for (const root of roots) {
      candidates.push(path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
    );
  }
  return candidates.find((c) => { try { return exists(c); } catch { return false; } }) || '';
}

function puppeteerEntry(ctx) {
  const browser = findSystemBrowser(ctx);
  if (browser) {
    return {
      kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-puppeteer'],
      env: {
        // Skip Puppeteer's bundled-Chrome download at install time and
        // launch the Chrome/Edge already on this computer instead.
        PUPPETEER_SKIP_DOWNLOAD: 'true',
        PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: 'true',
        PUPPETEER_CHROME_SKIP_DOWNLOAD: 'true',
        PUPPETEER_CHROME_HEADLESS_SHELL_SKIP_DOWNLOAD: 'true',
        PUPPETEER_EXECUTABLE_PATH: browser,
        PUPPETEER_LAUNCH_OPTIONS: JSON.stringify({ executablePath: browser, headless: false }),
      },
      initTimeoutMs: 180000,
    };
  }
  // No system browser: first connect must download Puppeteer's Chrome
  // (~280MB), so allow real time for it instead of timing out at 180s
  // mid-download and leaving a broken npx cache behind.
  return {
    kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-puppeteer'],
    initTimeoutMs: 600000,
    connectHint: 'Puppeteer is local (no login page opens). First connect downloads its Chrome browser (~280MB) because Google Chrome was not found on this computer — install Google Chrome and reconnect for a fast connect, or keep this window open until the download finishes.',
  };
}

/* Microsoft's official Playwright MCP is local (no login). Point it at
   the Chrome/Edge already installed so the first connect does not have
   to download Playwright's own Chromium; without a system browser the
   first tool call downloads Chromium, so allow real time for that. */
function playwrightEntry(ctx) {
  const browser = findSystemBrowser(ctx);
  const base = { kind: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] };
  if (browser) {
    const channel = /msedge/i.test(browser) ? 'msedge' : 'chrome';
    return { ...base, args: [...base.args, '--browser', channel], initTimeoutMs: 180000 };
  }
  return {
    ...base,
    initTimeoutMs: 600000,
    connectHint: 'Playwright is local (no login page opens). Google Chrome was not found on this computer, so the first browser tool call downloads Playwright Chromium — install Google Chrome and reconnect for a fast connect.',
  };
}

function catalogEntry(id, ctx) {
  const project = ctx.projectPath || ctx.homeDir || '.';
  switch (id) {
    case 'github':
      // Vertex's own GitHub API integration via OAuth — not the official GitHub MCP server.
      return { kind: 'github-oauth', implementation: 'vertex-github-api', officialMcpServer: false };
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
      // Vertex built-in fetch tool, in-process — not an official MCP server process.
      return { kind: 'builtin', implementation: 'vertex-built-in-fetch', officialMcpServer: false };
    case 'chromedevtools':
      return { kind: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] };
    case 'puppeteer':
      return puppeteerEntry(ctx);
    case 'playwright':
      return playwrightEntry(ctx);
    case 'firebase':
      // Official Firebase MCP server ships inside firebase-tools.
      // Sign-in is the Firebase CLI login: the server's own
      // firebase_login tool opens the Google sign-in and returns the
      // login URL/session for the user; project tools then use that
      // account. No API key.
      return {
        kind: 'stdio', command: 'npx', args: ['-y', 'firebase-tools@latest', 'mcp'], cwd: project,
        initTimeoutMs: 600000, firebaseLogin: true,
        // Without this, google-auth-library probes the GCP metadata
        // server during tools/list and can stall past the timeout on a
        // normal desktop (verified: tools/list never answered in 60s;
        // with detection off it answers in seconds).
        env: { METADATA_SERVER_DETECTION: 'none' },
        connectHint: 'Firebase first connect downloads firebase-tools, then opens the Firebase sign-in page in your browser.',
      };
    case 'shopify':
      // Official Shopify Dev MCP (local, no authentication): Shopify
      // docs, API schemas and GraphQL/Liquid/theme validation. It does
      // not read store data — Shopify's store-management MCP
      // (setup.shopify.com) is not open to third-party OAuth clients
      // yet, so Vertex does not pretend a store sign-in can work.
      // Store work goes through the Shopify CLI's own sign-in.
      return {
        kind: 'stdio', command: 'npx', args: ['-y', '@shopify/dev-mcp@latest'], cwd: project,
        env: { OPT_OUT_INSTRUMENTATION: 'true' }, initTimeoutMs: 300000,
      };
    case 'slack':
      // Slack's official remote MCP only accepts confidential OAuth
      // from a directory-published/internal Slack app (no dynamic
      // registration), so a Vertex browser sign-in cannot work until
      // Zemmind Group publishes a Slack app. The real connectable
      // route today is the user's own Slack user/bot token.
      return {
        kind: 'http', url: REMOTE.slack,
        secret: {
          label: 'Slack token',
          placeholder: 'xoxp-… or xoxb-…',
          header: 'Authorization', prefix: 'Bearer ',
          help: 'Slack does not allow Vertex browser sign-in yet (only approved Slack apps). Create a Slack app in your workspace, add the user/bot scopes you need, install it, and paste its token (xoxp- or xoxb-). It is stored encrypted on this computer.',
        },
      };
    case 'dropbox':
      // Browser OAuth first; if Dropbox refuses dynamic registration
      // for Vertex (curated clients only), fall back to asking for a
      // Dropbox access token instead of failing with no way forward.
      return {
        kind: 'http', url: REMOTE.dropbox,
        secretFallback: {
          label: 'Dropbox access token',
          placeholder: 'sl.…',
          header: 'Authorization', prefix: 'Bearer ',
          help: 'Dropbox refused automatic sign-in registration for Vertex. Create an app in the Dropbox App Console, generate an access token, and paste it here. It is stored encrypted on this computer.',
        },
      };
    case 'mongodb':
      return {
        kind: 'stdio', command: 'npx', args: ['-y', 'mongodb-mcp-server'],
        secret: {
          label: 'MongoDB connection string', placeholder: 'mongodb+srv://user:password@cluster.mongodb.net/', env: 'MDB_MCP_CONNECTION_STRING',
          help: 'Paste your MongoDB connection string (Atlas: Connect → Drivers). It is stored encrypted on this computer and never sent to the AI model.',
        },
      };
    case 'postgresql':
      return {
        kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres', '{secret}'],
        secret: {
          label: 'PostgreSQL connection string', placeholder: 'postgresql://user:password@host:5432/dbname',
          help: 'Paste your PostgreSQL connection string. Queries run read-only. It is stored encrypted on this computer and never sent to the AI model.',
        },
      };
    default: {
      if (GOOGLE_SERVERS[id]) {
        // Dedicated MCP client if configured, so sensitive-scope
        // verification/testing never blocks plain Google sign-in.
        const auth = require('./auth');
        const cfg = auth.googleMcpConfig ? auth.googleMcpConfig() : auth.googleConfig();
        return {
          kind: 'http',
          url: GOOGLE_SERVERS[id].url,
          oauthPreset: {
            provider: 'google',
            clientId: cfg.clientId,
            clientSecret: cfg.clientSecret,
            authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
            tokenEndpoint: 'https://oauth2.googleapis.com/token',
            scopes: GOOGLE_SERVERS[id].scopes.map(GOOGLE_SCOPE).join(' '),
          },
        };
      }
      if (REMOTE[id]) return { kind: 'http', url: REMOTE[id] };
      return null;
    }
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
  constructor(def, secretValue, opts = {}) {
    this.def = def;
    this.secretValue = secretValue || '';
    this.signal = opts.signal || null;
    this.onPhase = opts.onPhase || null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderrTail = '';
    this.badStdout = '';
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
      (cmd === 'npx' ? 'Node.js must be installed on this computer.'
        : /python/i.test(cmd) ? 'Python must be installed on this computer and available as "' + cmd + '".'
        : ''))));
    this.proc.on('exit', (code) => {
      const tail = this.stderrTail.trim().split('\n').slice(-3).join(' ');
      this.failAll(new Error(
        `MCP server exited (code ${code}) before finishing the connection.` +
        (tail ? ' ' + tail : '') +
        (this.badStdout ? ` It printed non-MCP text to stdout: "${this.badStdout.slice(0, 160)}" — MCP servers must send JSON-RPC on stdout and logs to stderr.` : '')));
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
      try { msg = JSON.parse(line); } catch {
        if (!this.badStdout) this.badStdout = line;
        continue;
      }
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
        reject(new Error(
          `MCP ${method} timed out after ${Math.round(timeoutMs / 1000)}s — the server did not answer.` +
          (this.badStdout ? ` It printed non-MCP text to stdout: "${this.badStdout.slice(0, 160)}" — MCP servers must send JSON-RPC on stdout and logs to stderr.` : '') +
          (this.stderrTail ? ' Server log: ' + this.stderrTail.trim().split('\n').slice(-2).join(' ') : '') +
          (this.def.connectHint ? ' ' + this.def.connectHint : '')));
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
    if (this.signal && this.signal.aborted) throw cancelledMcpError();
    if (this.onPhase) this.onPhase(this.def.command === 'npx'
      ? 'Downloading / starting local MCP server (first time can take a few minutes)…'
      : 'Starting local MCP server…');
    this.start();
    if (this.signal) {
      this._onAbort = () => { this.failAll(cancelledMcpError()); this.close(); };
      this.signal.addEventListener('abort', this._onAbort, { once: true });
    }
    // First npx run downloads the package, so allow generous time.
    const result = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    }, this.def.initTimeoutMs || 180000);
    this.notify('notifications/initialized');
    return result;
  }

  async listTools() {
    // tools/list gets the same generous budget as initialize: some
    // servers (Firebase) do real work before listing tools, and a
    // hardcoded 60s here killed the connect with the loader spinning
    // and no sign-in page ever opening.
    const result = await this.request('tools/list', {}, this.def.initTimeoutMs || 180000);
    return (result && result.tools) || [];
  }

  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args || {} }, this.def.callTimeoutMs || 180000);
  }

  close() {
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    try {
      if (process.platform === 'win32' && proc.pid) {
        // proc is cmd.exe; killing only it orphans npx/node (and a
        // half-finished Puppeteer Chrome download keeps running and
        // locks the npx cache, so the next connect also hangs).
        // Synchronous: callers (plugin remove) delete the server's
        // folder right after close(), and Windows cannot delete a
        // directory that is still a running process's cwd — an async
        // taskkill raced that delete and left the files behind.
        spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'],
          { windowsHide: true, timeout: 10000 });
      } else {
        proc.kill();
      }
    } catch { /* noop */ }
  }
}

/* --------------------------- HTTP client --------------------------- */
function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* OAuth metadata discovery URLs for an authorization-server issuer.
   RFC 8414 / OpenID Connect Discovery insert the well-known segment
   between the origin and the issuer path — e.g. Stripe's issuer
   https://access.stripe.com/mcp publishes metadata at
   https://access.stripe.com/.well-known/oauth-authorization-server/mcp
   (appending to the issuer 404s, which made Stripe look like it needed
   a pre-registered client / "setup required"). Append-style URLs are
   kept as a fallback for servers that publish them that way. */
function oauthDiscoveryUrls(authServer) {
  const base = String(authServer || '').replace(/\/+$/, '');
  const urls = [];
  const add = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  try {
    const u = new URL(base);
    const issuerPath = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    add(u.origin + '/.well-known/oauth-authorization-server' + issuerPath);
    add(u.origin + '/.well-known/openid-configuration' + issuerPath);
  } catch { /* fall through to append-style */ }
  add(base + '/.well-known/oauth-authorization-server');
  add(base + '/.well-known/openid-configuration');
  return urls;
}

function cancelledMcpError() {
  const e = new Error('MCP connection cancelled. You can try again.');
  e.code = 'MCP_CANCELLED';
  return e;
}

/* Every OAuth network step is bounded: a hung discovery/registration/
   token fetch used to leave the plus-button spinner running forever
   with no website ever opening. */
async function fetchBounded(fetchImpl, url, options = {}, opts = {}) {
  const { timeoutMs = 15000, signal = null, label = 'MCP sign-in' } = opts;
  if (signal && signal.aborted) throw cancelledMcpError();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { controller.abort(); } catch { /* noop */ } }, timeoutMs);
  const onAbort = () => { try { controller.abort(); } catch { /* noop */ } };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await (fetchImpl || fetch)(url, { ...options, signal: controller.signal });
  } catch (e) {
    if (signal && signal.aborted) throw cancelledMcpError();
    if (timedOut) {
      const err = new Error(`${label} timed out contacting the service. Check your internet connection and try again.`);
      err.code = 'MCP_TIMEOUT';
      throw err;
    }
    const msg = String((e && e.message) || e);
    if (/fetch failed|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ETIMEDOUT|ECONNRESET/i.test(msg)) {
      throw new Error('No internet connection. Check your internet and try again.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}


/* Wait for an OAuth redirect on a loopback listener. Bounded (5 min),
   cancellable via AbortSignal, and the browser-open is awaited/checked
   so a failed default browser fails fast instead of spinning. The
   onPhase callback lets the UI say what is happening ("Opening sign-in
   page…", "Waiting for you to sign in in your browser…"). */
function waitForOAuthCode({ state, buildAuthUrl, openExternal, signal, onPhase, label, waitTimeoutMs = 5 * 60 * 1000, timeoutHint = '' }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const server = http.createServer((req, res) => {
      const page = (title, msg) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#09090B;color:#F4F4F5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div></body></html>`);
        } catch { /* browser gone */ }
      };
      let u;
      try { u = new URL(req.url, 'http://localhost'); } catch { page('Vertex', 'Waiting for sign-in…'); return; }
      const error = u.searchParams.get('error');
      const got = u.searchParams.get('code');
      if (!error && !got) { page('Vertex', 'Waiting for sign-in…'); return; }
      if (error) {
        page('Connection cancelled', 'You can close this tab and return to Vertex.');
        finish(reject, error === 'access_denied'
          ? new Error(`${label} was not approved (access_denied). If Google showed "Access blocked", this account is not an approved tester yet — see the Google verification guide.`)
          : new Error(`${label} failed (${error}). Please try again.`));
        return;
      }
      if (u.searchParams.get('state') !== state) {
        page('Connection failed', 'Security check failed. Try again from Vertex.');
        finish(reject, new Error(`${label} security check failed. Please try again.`));
        return;
      }
      page('Connected to Vertex', 'You can close this tab and return to the app.');
      const port = server.address() && server.address().port;
      finish(resolve, { code: got, redirectUri: `http://localhost:${port}/callback` });
    });
    function finish(fn, val) {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
      try { server.close(); } catch { /* noop */ }
      fn(val);
    }
    function onAbort() { finish(reject, cancelledMcpError()); }
    server.on('error', (e) => finish(reject, e));
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => {
      finish(reject, new Error(`${label} timed out waiting in your browser. Please try connecting again.${timeoutHint}`));
    }, waitTimeoutMs);
    if (timer.unref) timer.unref();
    listenLoopback(server, async (port) => {
      if (settled) return;
      try {
        const authUrl = await buildAuthUrl(`http://localhost:${port}/callback`);
        if (settled) return;
        if (onPhase) onPhase('Opening sign-in page in your browser…');
        await openExternalChecked(openExternal, authUrl, { signal, label });
        if (!settled && onPhase) onPhase('Waiting for you to sign in in your browser…');
      } catch (e) {
        finish(reject, e && e.code === 'AUTH_CANCELLED' ? cancelledMcpError() : e);
      }
    });
  });
}

class HttpClient {
  constructor(def, opts) {
    this.url = def.url;
    this.headers = def.headers || {};
    this.store = opts.store;
    this.id = opts.id;
    this.openExternal = opts.openExternal;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.sessionId = null;
    this.nextId = 1;
    this.oauthPreset = def.oauthPreset || null;
    this.preserveOnFail = !!opts.preserveOnFail;
    this.signal = opts.signal || null;
    this.onPhase = opts.onPhase || null;
    this.oauthTimeoutMs = opts.oauthTimeoutMs || 15000;
    const saved = this.store ? this.store.getMcpSecret(this.id) : null;
    this.oauth = (saved && saved.oauth) || null; // {accessToken, refreshToken, clientId, tokenEndpoint, expiresAt}
    // Token-authenticated remote servers (Slack, Dropbox fallback):
    // the user-entered token goes in a header and no OAuth flow runs.
    const secretDef = def.secret || def.secretFallback;
    const secretValue = opts.secretValue || (saved && saved.value) || '';
    this.tokenAuth = !!(secretDef && secretDef.header && secretValue);
    this.secretLabel = (secretDef && secretDef.label) || 'token';
    if (this.tokenAuth) {
      this.headers = { ...this.headers, [secretDef.header]: (secretDef.prefix || '') + secretValue };
      this.oauth = null;
    }
  }

  saveOauth() {
    if (this.store) this.store.saveMcp(this.id, { secret: { oauth: this.oauth } });
  }

  async tryRefreshToken() {
    if (!this.oauth || !this.oauth.refreshToken || !this.oauth.tokenEndpoint || !this.oauth.clientId) {
      return false;
    }
    try {
      const res = await fetchBounded(this.fetchImpl, this.oauth.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: this.oauth.refreshToken,
          client_id: this.oauth.clientId,
          ...(this.oauthPreset && this.oauthPreset.clientSecret
            ? { client_secret: this.oauthPreset.clientSecret } : {}),
          ...(this.oauthPreset ? {} : { resource: this.url }),
        }).toString(),
      }, { timeoutMs: 10000, signal: this.signal, label: 'MCP sign-in refresh' });
      const tokens = await res.json().catch(() => ({}));
      if (!res.ok || !tokens.access_token) return false;
      this.oauth = {
        ...this.oauth,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || this.oauth.refreshToken,
        expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : this.oauth.expiresAt,
      };
      this.saveOauth();
      return true;
    } catch {
      return false;
    }
  }

  async rawRequest(body, timeoutMs = 60000) {
    if (this.oauth && this.oauth.expiresAt && Date.now() > this.oauth.expiresAt - 60000) {
      await this.tryRefreshToken();
    }
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
      ...this.headers,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.oauth && this.oauth.accessToken) headers.Authorization = `Bearer ${this.oauth.accessToken}`;
    let res;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST', headers, body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/fetch failed|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ETIMEDOUT/i.test(msg)) {
        throw new Error('No internet connection. Check your internet and try again.');
      }
      throw e;
    }
    const sid = res.headers.get && res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    return res;
  }

  async rpc(method, params, timeoutMs) {
    const id = this.nextId++;
    let res = await this.rawRequest({ jsonrpc: '2.0', id, method, params: params || {} }, timeoutMs);
    if ((res.status === 401 || res.status === 403) && this.tokenAuth) {
      throw new Error('This MCP server rejected the ' + this.secretLabel + ' you entered. Check the token and its scopes/permissions, then reconnect.');
    }
    if (res.status === 401 || res.status === 403) {
      // Some servers answer 403 (not 401) when unauthenticated; both
      // mean "sign in first" when they carry OAuth metadata.
      const refreshed = res.status === 401 ? await this.tryRefreshToken() : false;
      if (refreshed) {
        res = await this.rawRequest({ jsonrpc: '2.0', id, method, params: params || {} }, timeoutMs);
      }
      if (res.status === 401 || res.status === 403) {
        await this.authorize(res);
        res = await this.rawRequest({ jsonrpc: '2.0', id, method, params: params || {} }, timeoutMs);
      }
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
    if (this.oauthPreset) return this.authorizePreset();
    if (this.onPhase) this.onPhase('Contacting the service to start sign-in…');
    const wwwAuth = (firstRes && firstRes.headers.get && firstRes.headers.get('www-authenticate')) || '';
    const metaMatch = /resource_metadata="?([^",]+)"?/.exec(wwwAuth);
    let authServer = null;
    let scopes = '';
    if (metaMatch) {
      const prmRes = await fetchBounded(this.fetchImpl, metaMatch[1], {}, { signal: this.signal, label: 'MCP sign-in', timeoutMs: this.oauthTimeoutMs });
      const prm = await prmRes.json().catch(() => ({}));
      authServer = (prm.authorization_servers || [])[0];
      scopes = (prm.scopes_supported || []).join(' ');
    }
    if (!authServer) authServer = new URL(this.url).origin;
    let meta = null;
    for (const discoveryUrl of oauthDiscoveryUrls(authServer)) {
      try {
        const r = await fetchBounded(this.fetchImpl, discoveryUrl, {}, { signal: this.signal, label: 'MCP sign-in', timeoutMs: this.oauthTimeoutMs });
        if (r.ok) {
          const candidate = await r.json().catch(() => null);
          if (candidate && candidate.authorization_endpoint && candidate.token_endpoint) { meta = candidate; break; }
        }
      } catch (e) {
        if (e && (e.code === 'MCP_CANCELLED' || e.code === 'MCP_TIMEOUT')) throw e;
        /* try next discovery URL */
      }
    }
    if (!meta) {
      throw new Error('This MCP server needs OAuth but does not publish authorization metadata Vertex can use. It likely needs a pre-registered client or API key.');
    }
    const state = b64url(crypto.randomBytes(16));
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const { code, redirectUri } = await waitForOAuthCode({
      state, openExternal: this.openExternal, signal: this.signal, onPhase: this.onPhase,
      label: 'MCP authorization',
      buildAuthUrl: async (redirect) => {
        let clientId = this.oauth && this.oauth.clientId;
        if (!clientId) {
          if (!meta.registration_endpoint) {
            throw new Error('This MCP server does not support automatic client registration. It needs a pre-registered OAuth client — Vertex cannot connect it yet.');
          }
          const register = async (withScope) => {
            const reg = await fetchBounded(this.fetchImpl, meta.registration_endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                client_name: 'Vertex',
                redirect_uris: [redirect],
                grant_types: ['authorization_code', 'refresh_token'],
                response_types: ['code'],
                token_endpoint_auth_method: 'none',
                ...(withScope && scopes ? { scope: scopes } : {}),
              }),
            }, { signal: this.signal, label: 'MCP sign-in registration', timeoutMs: this.oauthTimeoutMs });
            return { reg, json: await reg.json().catch(() => ({})) };
          };
          let { reg, json: regJson } = await register(true);
          // Some services reject the advertised scope list at
          // registration; retry once without scope instead of failing.
          if ((!reg.ok || !regJson.client_id) && scopes) ({ reg, json: regJson } = await register(false));
          if (!reg.ok || !regJson.client_id) {
            throw new Error('MCP client registration was refused by this service (' + reg.status + (regJson.error_description ? ': ' + regJson.error_description : '') + '). This service only allows pre-approved OAuth clients, so Vertex cannot connect it until Zemmind Group registers Vertex with them.');
          }
          clientId = regJson.client_id;
          this.oauth = { ...(this.oauth || {}), clientId };
        }
        this._pendingClientId = clientId;
        this._pendingVerifier = verifier;
        return meta.authorization_endpoint + '?' + new URLSearchParams({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: redirect,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          resource: this.url,
          ...(scopes ? { scope: scopes } : {}),
        }).toString();
      },
    });
    if (this.onPhase) this.onPhase('Finishing sign-in…');
    const tokenRes = await fetchBounded(this.fetchImpl, meta.token_endpoint, {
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
    }, { signal: this.signal, label: 'MCP sign-in', timeoutMs: this.oauthTimeoutMs });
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

  /* Pre-registered OAuth client (Google Workspace): no discovery or
     dynamic registration — open Google sign-in with this server's
     scopes, PKCE loopback redirect, offline access for a refresh
     token so the connection survives restarts. */
  async authorizePreset() {
    const preset = this.oauthPreset;
    if (!preset.clientId) {
      throw new Error('Google sign-in is not configured in this Vertex build (missing Google OAuth client).');
    }
    const state = b64url(crypto.randomBytes(16));
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const { code, redirectUri } = await waitForOAuthCode({
      state, openExternal: this.openExternal, signal: this.signal, onPhase: this.onPhase,
      label: 'Google sign-in',
      timeoutHint: ' If Google showed "Access blocked: Vertex has not completed the Google verification process", this Google account must be added as a test user (or Vertex must finish Google verification) before it can connect.',
      buildAuthUrl: async (redirect) => preset.authorizationEndpoint + '?' + new URLSearchParams({
        client_id: preset.clientId,
        redirect_uri: redirect,
        response_type: 'code',
        scope: preset.scopes,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        access_type: 'offline',
        prompt: 'select_account consent',
        include_granted_scopes: 'true',
      }).toString(),
    });
    if (this.onPhase) this.onPhase('Finishing Google sign-in…');
    const tokenRes = await fetchBounded(this.fetchImpl, preset.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: preset.clientId,
        ...(preset.clientSecret ? { client_secret: preset.clientSecret } : {}),
        code_verifier: verifier,
      }).toString(),
    }, { signal: this.signal, label: 'Google sign-in', timeoutMs: this.oauthTimeoutMs });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.access_token) {
      throw new Error('Google sign-in failed: ' + (tokens.error_description || tokens.error || tokenRes.status));
    }
    this.oauth = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || (this.oauth && this.oauth.refreshToken) || '',
      clientId: preset.clientId,
      tokenEndpoint: preset.tokenEndpoint,
      expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0,
    };
    this.saveOauth();
  }

  async initialize() {
    if (this.oauthPreset) {
      // Google's servers answer tools/list without a token, so never
      // report Connected until the user has actually signed in.
      const expired = !this.oauth || !this.oauth.accessToken
        || (this.oauth.expiresAt && Date.now() > this.oauth.expiresAt - 60000);
      if (expired && !(await this.tryRefreshToken())) {
        if (this.preserveOnFail) {
          throw new Error('Google sign-in needed — click Connect to sign in.');
        }
        await this.authorizePreset();
      }
    }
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
    headers: { 'User-Agent': USER_AGENT },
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

/* --------------------- built-in free GitHub OAuth MCP --------------------- */
const GITHUB_TOOLS = [
  {
    name: 'list_repos',
    description: 'List the authenticated GitHub user\'s repositories (public & private).',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Max repos to return (default 20)' } } },
  },
  {
    name: 'create_repo',
    description: 'Create a new GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repository name' },
        description: { type: 'string', description: 'Short description' },
        private: { type: 'boolean', description: 'True for private repo (default false)' },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_repo_files',
    description: 'List files and directories inside a GitHub repository path.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner username or org' },
        repo: { type: 'string', description: 'Repository name' },
        path: { type: 'string', description: 'Optional path inside repo (default root)' },
        branch: { type: 'string', description: 'Optional branch name' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'get_file_contents',
    description: 'Read a file from a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' },
        path: { type: 'string' }, branch: { type: 'string' },
      },
      required: ['owner', 'repo', 'path'],
    },
  },
  {
    name: 'create_or_update_file',
    description: 'Create, update, or upload a file to a GitHub repository. Provide text `content`, OR `localPath` (relative to connected project folder) to upload any local file/image directly to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' },
        path: { type: 'string', description: 'Target file path in GitHub repo' },
        message: { type: 'string', description: 'Commit message' },
        content: { type: 'string', description: 'Text content to write' },
        localPath: { type: 'string', description: 'Optional local project file path to upload directly' },
        branch: { type: 'string', description: 'Optional branch name' },
      },
      required: ['owner', 'repo', 'path'],
    },
  },
  {
    name: 'delete_repo_file',
    description: 'Delete a file from a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' },
        path: { type: 'string' }, message: { type: 'string' }, branch: { type: 'string' },
      },
      required: ['owner', 'repo', 'path'],
    },
  },
  {
    name: 'list_issues',
    description: 'List open or closed issues in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed', 'all'] },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'create_issue',
    description: 'Create a new issue in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' },
        title: { type: 'string' }, body: { type: 'string' },
      },
      required: ['owner', 'repo', 'title'],
    },
  },
  {
    name: 'list_pull_requests',
    description: 'List pull requests in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed', 'all'] },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'search_code',
    description: 'Search code on GitHub (e.g. "repo:owner/name query").',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
];

class GitHubMcpClient {
  constructor({ store, openExternal, getProjectPath, fetchImpl, signal, onPhase }) {
    this.store = store;
    this.openExternal = openExternal;
    this.signal = signal || null;
    this.onPhase = onPhase || null;
    this.getProjectPath = getProjectPath;
    this.fetchImpl = fetchImpl || fetch;
    const saved = store ? store.getMcpSecret('github') : null;
    this.token = (saved && saved.githubToken) || '';
    this.login = (saved && saved.login) || '';
  }

  async api(endpoint, opts = {}) {
    const url = endpoint.startsWith('http') ? endpoint : `https://api.github.com${endpoint}`;
    let res;
    try {
      res = await this.fetchImpl(url, {
        method: opts.method || 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': USER_AGENT,
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(45000),
      });
    } catch (e) {
      throw new Error('No internet connection. Check your internet and try again.');
    }
    const json = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new Error(`GitHub authorization has expired. Reconnect GitHub in Settings > MCP Servers or verify permissions: ${GITHUB_PERMISSIONS_URL}`);
    }
    if (res.status === 403 || res.status === 404) {
      const detail = json.message || res.statusText;
      throw new Error(`GitHub permission required (${res.status}: ${detail}). Grant repository / organization access here: ${GITHUB_PERMISSIONS_URL}`);
    }
    if (!res.ok) {
      throw new Error(`GitHub API error ${res.status}: ${json.message || res.statusText}`);
    }
    return json;
  }

  async initialize(opts = {}) {
    if (this.token) {
      try {
        const me = await this.api('/user');
        this.login = me.login || this.login;
        return { login: this.login };
      } catch (e) {
        if (opts.preserveOnFail) throw e;
        // Token revoked: re-authorize via direct browser OAuth.
        this.token = '';
      }
    }
    if (opts.preserveOnFail) {
      throw new Error('GitHub token missing — click Connect to sign in.');
    }
    const { githubAuthorize } = require('./github-oauth');
    if (this.onPhase) this.onPhase('Opening GitHub authorization in your browser…');
    this.token = await githubAuthorize({ scope: 'repo read:user user:email', openExternal: this.openExternal, fetchImpl: this.fetchImpl, signal: this.signal, label: 'GitHub authorization', waitTimeoutMs: 5 * 60 * 1000 });
    const me = await this.api('/user');
    this.login = me.login || '';
    if (this.store) this.store.saveMcp('github', { secret: { githubToken: this.token, login: this.login } });
    return { login: this.login };
  }

  async listTools() { return GITHUB_TOOLS; }

  async callTool(name, args = {}) {
    const textRes = (t) => ({ content: [{ type: 'text', text: t }], isError: false });
    const encPath = (p) => String(p || '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    switch (name) {
      case 'list_repos': {
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
        const repos = await this.api(`/user/repos?sort=updated&per_page=${limit}`);
        const lines = repos.map((r) => `${r.full_name} (${r.private ? 'private' : 'public'}) — ${r.html_url}${r.description ? ' · ' + r.description : ''}`);
        return textRes(lines.length ? `Signed in as @${this.login}\n` + lines.join('\n') : 'No repositories found.');
      }
      case 'create_repo': {
        const r = await this.api('/user/repos', {
          method: 'POST',
          body: { name: args.name, description: args.description || '', private: !!args.private, auto_init: true },
        });
        return textRes(`Created repository ${r.full_name}: ${r.html_url}`);
      }
      case 'list_repo_files': {
        const p = args.path ? '/' + encPath(args.path) : '';
        const q = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : '';
        const items = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/contents${p}${q}`);
        const list = Array.isArray(items) ? items : [items];
        return textRes(list.map((it) => `${it.type === 'dir' ? '[dir]' : '[file]'} ${it.path} (${it.size || 0}B)`).join('\n'));
      }
      case 'get_file_contents': {
        const q = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : '';
        const item = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/contents/${encPath(args.path)}${q}`);
        const decoded = item.content ? Buffer.from(String(item.content).replace(/\n/g, ''), 'base64').toString('utf8') : '';
        return textRes(`File: ${item.path} (sha: ${item.sha})\nURL: ${item.html_url}\n\n${decoded.slice(0, 28000)}`);
      }
      case 'create_or_update_file': {
        let base64Content;
        if (args.localPath) {
          const root = this.getProjectPath ? this.getProjectPath() : null;
          if (!root) throw new Error('Open a project folder first to upload a local file.');
          const full = path.resolve(root, String(args.localPath));
          const rel = path.relative(path.resolve(root), full);
          if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('localPath must be inside the connected project folder.');
          base64Content = fs.readFileSync(full).toString('base64');
        } else {
          base64Content = Buffer.from(String(args.content == null ? '' : args.content), 'utf8').toString('base64');
        }
        let sha;
        try {
          const q = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : '';
          const existing = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/contents/${encPath(args.path)}${q}`);
          if (existing && existing.sha) sha = existing.sha;
        } catch { /* new file */ }
        const put = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/contents/${encPath(args.path)}`, {
          method: 'PUT',
          body: {
            message: args.message || (sha ? `Update ${args.path}` : `Add ${args.path}`),
            content: base64Content,
            ...(sha ? { sha } : {}),
            ...(args.branch ? { branch: args.branch } : {}),
          },
        });
        return textRes(`${sha ? 'Updated' : 'Uploaded'} ${args.path} in ${args.owner}/${args.repo}\nURL: ${put.content && put.content.html_url ? put.content.html_url : ''}`);
      }
      case 'delete_repo_file': {
        const q = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : '';
        const existing = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/contents/${encPath(args.path)}${q}`);
        await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/contents/${encPath(args.path)}`, {
          method: 'DELETE',
          body: {
            message: args.message || `Delete ${args.path}`,
            sha: existing.sha,
            ...(args.branch ? { branch: args.branch } : {}),
          },
        });
        return textRes(`Deleted ${args.path} from ${args.owner}/${args.repo}.`);
      }
      case 'list_issues': {
        const st = args.state || 'open';
        const items = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues?state=${encodeURIComponent(st)}&per_page=25`);
        const onlyIssues = items.filter((i) => !i.pull_request);
        return textRes(onlyIssues.length ? onlyIssues.map((i) => `#${i.number} [${i.state}] ${i.title} — ${i.html_url}`).join('\n') : 'No issues found.');
      }
      case 'create_issue': {
        const it = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/issues`, {
          method: 'POST',
          body: { title: args.title, body: args.body || '' },
        });
        return textRes(`Created issue #${it.number}: ${it.html_url}`);
      }
      case 'list_pull_requests': {
        const st = args.state || 'open';
        const prs = await this.api(`/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repo)}/pulls?state=${encodeURIComponent(st)}&per_page=25`);
        return textRes(prs.length ? prs.map((p) => `#${p.number} [${p.state}] ${p.title} (${p.head && p.head.ref} -> ${p.base && p.base.ref}) — ${p.html_url}`).join('\n') : 'No pull requests found.');
      }
      case 'search_code': {
        const r = await this.api(`/search/code?q=${encodeURIComponent(args.query)}&per_page=15`);
        const items = r.items || [];
        return textRes(items.length ? items.map((it) => `${it.repository && it.repository.full_name}: ${it.path} — ${it.html_url}`).join('\n') : 'No code matches found.');
      }
      default:
        return { content: [{ type: 'text', text: 'Unknown GitHub tool: ' + name }], isError: true };
    }
  }

  close() {}
}

/* ----------------------------- manager ----------------------------- */
function parseCustomEnv(envText) {
  const out = {};
  if (!envText) return out;
  for (const part of String(envText).split(/[\r\n,]+/)) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}

/* Split a custom command respecting "quoted args" (Windows paths etc.). */
function splitCommand(command) {
  const parts = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(command || ''))) !== null) {
    parts.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  }
  return parts;
}

/* Local catalog servers run via npx, which needs Node.js installed.
   Check once, fast, so a missing Node fails in seconds with a clear
   message instead of a minutes-long spinner and no website. */
let npxAvailableCache = null;
function checkNpxAvailable() {
  if (npxAvailableCache !== null) return npxAvailableCache;
  try {
    const r = process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/c', 'npx', '--version'], { timeout: 8000, windowsHide: true, encoding: 'utf8' })
      : spawnSync('npx', ['--version'], { timeout: 8000, encoding: 'utf8' });
    npxAvailableCache = !!(r && r.status === 0 && /\d+\.\d+/.test(String(r.stdout || '')));
  } catch { npxAvailableCache = false; }
  return npxAvailableCache;
}
function resetNpxCacheForTests() { npxAvailableCache = null; }

/* Parse a firebase_login tool result: either already signed in
   (email), or a login URL + session ID the user must verify in the
   browser before pasting back the authorization code. */
function parseFirebaseLogin(result) {
  const text = ((result && result.content) || [])
    .map((c) => (c.type === 'text' ? c.text : ''))
    .join('\n');
  const urlMatch = /https:\/\/auth\.firebase\.tools\/login\?\S+/.exec(text);
  const sessionMatch = /session ID is:\s*([A-Za-z0-9-]+)/i.exec(text);
  const emailMatch = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(text);
  return {
    text,
    url: urlMatch ? urlMatch[0] : '',
    sessionId: sessionMatch ? sessionMatch[1] : '',
    email: !urlMatch && emailMatch ? emailMatch[0] : '',
    isError: !!(result && result.isError),
  };
}

function createMcpManager(opts) {
  const store = opts.store;
  const openExternal = opts.openExternal;
  const onStatusChanged = opts.onStatusChanged;
  const clients = new Map(); // id -> {client, tools, def}
  const connecting = new Map(); // id -> { promise, controller, phase }
  const pendingFirebase = new Map(); // id -> { client, tools, def, timer }

  function emitStatus() {
    if (onStatusChanged) {
      try { onStatusChanged(status()); } catch { /* noop */ }
    }
  }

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
      const savedSecret = store.getMcpSecret(id) || {};
      const rawEnv = savedSecret.value || '';
      const secretEnv = (savedSecret.env && typeof savedSecret.env === 'object') ? savedSecret.env : {};
      const env = { ...parseCustomEnv(rawEnv), ...secretEnv };
      if (rec.custom.type === 'remote') {
        const headers = { ...((savedSecret.headers && typeof savedSecret.headers === 'object') ? savedSecret.headers : {}) };
        if (!headers.Authorization && !headers.authorization) {
          const kv = parseCustomEnv(rawEnv);
          if (kv.Authorization || kv.AUTHORIZATION) headers.Authorization = kv.Authorization || kv.AUTHORIZATION;
          else if (kv.API_KEY || kv.TOKEN) headers.Authorization = `Bearer ${kv.API_KEY || kv.TOKEN}`;
          else if (rawEnv && !rawEnv.includes('=')) headers.Authorization = `Bearer ${rawEnv.trim()}`;
        }
        return { kind: 'http', url: rec.custom.url, headers };
      }
      if (rec.custom.type === 'plugin') {
        const pluginDir = path.join(opts.dataDir || '.', 'mcp-plugins', rec.custom.pluginId || id);
        const root = rec.custom.root ? path.join(pluginDir, ...String(rec.custom.root).split('/')) : pluginDir;
        const entryPath = path.join(root, ...String(rec.custom.entry || '').split('/'));
        if (!rec.custom.entry || !fs.existsSync(entryPath)) {
          const err = new PluginError('PLUGIN_FILES_MISSING',
            `The uploaded plugin files for "${rec.custom.name || id}" are missing from this computer, so it cannot run.`,
            'Remove this plugin and upload it again.');
          err.isPluginError = true;
          throw err;
        }
        if (rec.custom.runtime === 'python') {
          return {
            kind: 'stdio',
            command: process.platform === 'win32' ? 'python' : 'python3',
            args: [entryPath], env, cwd: root, initTimeoutMs: 30000,
          };
        }
        // Node plugins run on Vertex's own runtime (Electron as Node),
        // so they work even without Node.js installed separately.
        return {
          kind: 'stdio', command: process.execPath, args: [entryPath],
          env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, cwd: root, initTimeoutMs: 30000,
        };
      }
      const parts = splitCommand(rec.custom.command);
      if (!parts.length) return null;
      const args = Array.isArray(rec.custom.args) && rec.custom.args.length
        ? rec.custom.args.map(String) : parts.slice(1);
      return { kind: 'stdio', command: parts[0], args, env, initTimeoutMs: 60000 };
    }
    return catalogEntry(id, ctx());
  }

  async function connect(id, connectOpts = {}) {
    if (clients.has(id)) {
      return { ok: true, toolCount: clients.get(id).tools.length, tools: toolNames(id) };
    }
    if (connecting.has(id)) return connecting.get(id).promise;
    const controller = new AbortController();
    if (connectOpts.signal) {
      if (connectOpts.signal.aborted) controller.abort();
      else connectOpts.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const entry = { promise: null, controller, phase: 'Connecting…' };
    const onPhase = (phase) => { entry.phase = phase; emitStatus(); };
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
      let initResult = null;
      let verifiedAccount = '';
      const isCustom = !!store.getMcpRecord(id).custom;
      if (def.kind === 'builtin') {
        client = { builtin: true, close() {} };
        tools = BUILTIN_TOOLS;
      } else if (def.kind === 'github-oauth') {
        client = new GitHubMcpClient({
          store, openExternal, signal: controller.signal, onPhase,
          getProjectPath: () => store.getProjectPath(),
        });
        initResult = await client.initialize({ preserveOnFail: !!connectOpts.preserveOnFail });
        tools = await client.listTools();
      } else if (def.kind === 'stdio') {
        if (def.command === 'npx' && !(opts.checkNpx ? opts.checkNpx() : checkNpxAvailable())) {
          throw new Error('Node.js is not installed on this computer, so this local MCP server cannot start. Install Node.js LTS from https://nodejs.org, restart Vertex, and connect again. (Remote MCPs like Notion and GitHub do not need Node.js.)');
        }
        const pending = def.firebaseLogin ? pendingFirebase.get(id) : null;
        if (pending && connectOpts.firebaseAuthCode) {
          // Resume the same Firebase server process that issued the
          // login session; the code is only valid for that session.
          clearTimeout(pending.timer);
          pendingFirebase.delete(id);
          client = pending.client; tools = pending.tools; initResult = pending.initResult;
          onPhase('Finishing Firebase sign-in…');
          const done = parseFirebaseLogin(await client.callTool('firebase_login', { authCode: String(connectOpts.firebaseAuthCode).trim() }));
          if (done.isError || done.url || !done.email) {
            client.close();
            throw new Error('Firebase sign-in did not complete' + (done.text ? ': ' + done.text.slice(0, 240) : '. Check the authorization code and try connecting again.'));
          }
          verifiedAccount = done.email;
        } else {
          if (pending) { clearTimeout(pending.timer); pending.client.close(); pendingFirebase.delete(id); }
          client = new StdioClient(def, secretValue, { signal: controller.signal, onPhase });
          try {
            initResult = await client.initialize();
            tools = await client.listTools();
            if (def.firebaseLogin) {
              if (!tools.some((t) => t.name === 'firebase_login')) {
                throw new Error('Firebase sign-in is required, but this Firebase server did not offer its sign-in tool, so Vertex will not mark it connected.');
              }
              // Connect must actually sign in: firebase_login returns
              // the browser login URL + session ID, or the signed-in
              // email. Without this the plus button only started the
              // server and no website ever opened.
              onPhase('Checking Firebase sign-in…');
              const login = parseFirebaseLogin(await client.callTool('firebase_login', {}));
              if (login.url && connectOpts.preserveOnFail) {
                // Startup/auto reconnect must never open a browser, and
                // must never claim Connected without a signed-in account.
                const err = new Error('Firebase sign-in required. Open Customizations and connect Firebase to sign in.');
                err.code = 'FIREBASE_SIGNIN_REQUIRED';
                throw err;
              }
              if (login.url) {
                const timer = setTimeout(() => {
                  const p = pendingFirebase.get(id);
                  if (p) { p.client.close(); pendingFirebase.delete(id); }
                }, 10 * 60 * 1000);
                if (timer.unref) timer.unref();
                pendingFirebase.set(id, { client, tools, def, initResult, timer });
                onPhase('Opening Firebase sign-in page in your browser…');
                await openExternalChecked(openExternal, login.url, { signal: controller.signal, label: 'Firebase sign-in' });
                const err = new Error('Finish Firebase sign-in in your browser, then paste the authorization code here.');
                err.needsFirebaseCode = { url: login.url, sessionId: login.sessionId };
                throw err;
              }
              if (login.isError || !login.email) {
                // No login URL and no verified account email is NOT a
                // sign-in. Previously this fell through and Firebase
                // showed Connected with no login at all.
                throw new Error('Firebase sign-in could not be verified' + (login.text ? ': ' + login.text.slice(0, 240) : '. Connect again and complete Firebase sign-in.'));
              }
              // Already signed in on this computer (Firebase CLI keeps
              // its own session): no new login page is needed, but the
              // account is verified and shown so it never looks fake.
              verifiedAccount = login.email;
            }
          } catch (e) {
            if (!e.needsFirebaseCode) client.close();
            throw e;
          }
        }
      } else {
        client = new HttpClient(def, { store, id, openExternal, secretValue, preserveOnFail: !!connectOpts.preserveOnFail, signal: controller.signal, onPhase });
        try {
          initResult = await client.initialize();
          tools = await client.listTools();
        } catch (e) {
          client.close();
          // OAuth-first servers with a token fallback (Dropbox): if the
          // service refuses automatic registration for Vertex, ask for
          // a token instead of dead-ending the connect.
          if (def.secretFallback && !secretValue
            && /registration|pre-registered|pre-approved|does not support automatic/i.test(String(e.message || e))) {
            const err = new Error(`This MCP server needs your ${def.secretFallback.label}.`);
            err.needsSecret = def.secretFallback;
            throw err;
          }
          throw e;
        }
      }
      // Zero tools != connected, for catalog servers too: a server
      // the AI cannot call anything on must not claim Connected.
      if (!Array.isArray(tools) || !tools.length) {
        try { client.close(); } catch { /* noop */ }
        const err = new Error(`"${id}" connected but offers no tools, so Vertex has nothing to use. It is not marked connected.`);
        err.code = 'NO_TOOLS';
        throw err;
      }
      if (tools.some((t) => !t || typeof t.name !== 'string' || !t.name.trim())) {
        try { client.close(); } catch { /* noop */ }
        const err = new Error(`"${id}" returned a tool without a name in tools/list, which Vertex cannot use. It is not marked connected.`);
        err.code = 'BAD_TOOLS';
        throw err;
      }
      // A custom/uploaded server only counts as Connected if it really
      // speaks MCP and exposes usable tools — otherwise a clear error
      // and nothing is marked connected.
      if (isCustom) {
        const name = (store.getMcpRecord(id).custom || {}).name || id;
        const rejectCustom = (code, message, hint) => {
          try { client.close(); } catch { /* noop */ }
          const err = new PluginError(code, message, hint);
          err.isPluginError = true;
          throw err;
        };
        if (!initResult || typeof initResult !== 'object' || !initResult.protocolVersion) {
          rejectCustom('NOT_AN_MCP_SERVER',
            `"${name}" answered, but not like an MCP server: its initialize response has no protocolVersion.`,
            'Vertex needs a real MCP server (initialize + tools/list). Check that you uploaded the MCP server, not a normal app or API.');
        }
        if (!Array.isArray(tools) || !tools.length) {
          rejectCustom('NO_TOOLS',
            `"${name}" connected but offers no tools, so Vertex has nothing to use.`,
            'An MCP server for Vertex must expose at least one tool via tools/list. Add a tool to the server and upload again.');
        }
        const badTool = tools.find((t) => !t || typeof t.name !== 'string' || !t.name.trim());
        if (badTool) {
          rejectCustom('BAD_TOOLS',
            `"${name}" returned a tool without a name in tools/list, which Vertex cannot use.`,
            'Every MCP tool needs a name and an inputSchema. Fix the tool definitions in the server and upload again.');
        }
      }
      clients.set(id, { client, tools, def });
      const prevRec = store.getMcpRecord(id);
      const patch = {
        connected: true,
        enabled: prevRec.enabled !== false,
        tools: tools.map((t) => t.name),
        // Per-tool on/off choices persist across reconnects — a
        // reconnect must never reset a tool the user turned off.
        disabledTools: Array.isArray(prevRec.disabledTools) ? prevRec.disabledTools : [],
        implementation: def.implementation || (isCustom ? 'custom' : 'mcp-server'),
        officialMcpServer: def.officialMcpServer !== false,
        lastError: '',
        accountEmail: verifiedAccount,
      };
      if ((def.secret || def.secretFallback || isCustom) && secretValue) patch.secret = { ...(savedSecret || {}), value: secretValue };
      store.saveMcp(id, patch);
      emitStatus();
      return { ok: true, toolCount: tools.length, tools: tools.map((t) => t.name), accountEmail: verifiedAccount };
    })();
    entry.promise = run;
    connecting.set(id, entry);
    emitStatus();
    try {
      return await run;
    } catch (e) {
      // Never permanently disconnect an already-connected MCP on transient offline startup!
      if (connectOpts.preserveOnFail) {
        store.saveMcp(id, { lastError: String(e.message || e) });
      } else {
        store.saveMcp(id, { connected: false, lastError: String(e.message || e) });
      }
      emitStatus();
      throw e;
    } finally {
      connecting.delete(id);
      emitStatus();
    }
  }

  function cancelConnect(id) {
    const entry = connecting.get(id);
    if (entry) { try { entry.controller.abort(); } catch { /* noop */ } }
    const pending = pendingFirebase.get(id);
    if (pending) { clearTimeout(pending.timer); pending.client.close(); pendingFirebase.delete(id); }
    emitStatus();
    return { ok: true, cancelled: !!entry };
  }

  function disconnect(id) {
    cancelConnect(id);
    const entry = clients.get(id);
    if (entry) { try { entry.client.close(); } catch { /* noop */ } clients.delete(id); }
    store.saveMcp(id, { connected: false, tools: [], secret: null, accountEmail: '' });
    emitStatus();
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
      const savedConnected = !!records[id].connected;
      const disabledTools = Array.isArray(records[id].disabledTools) ? [...records[id].disabledTools] : [];
      const liveTools = live ? live.tools.map((t) => t.name) : [];
      const isLive = !!live && liveTools.length > 0;
      out[id] = {
        // connected/live/aiUsable mean verified live RIGHT NOW.
        // A saved connection whose reconnect failed (or has not run
        // yet) is savedConnected + needsReconnect, never connected.
        connected: isLive,
        live: isLive,
        aiUsable: isLive && records[id].enabled !== false
          && liveTools.some((n) => !disabledTools.includes(n)),
        savedConnected,
        needsReconnect: savedConnected && !isLive && !connecting.has(id),
        connecting: connecting.has(id),
        connectPhase: connecting.has(id) ? connecting.get(id).phase : '',
        enabled: records[id].enabled !== false,
        tools: liveTools,
        savedTools: Array.isArray(records[id].tools) ? [...records[id].tools] : [],
        toolCount: liveTools.length,
        savedToolCount: (records[id].tools || []).length,
        disabledTools,
        toolStates: liveTools.map((name) => ({ name, on: !disabledTools.includes(name) })),
        implementation: records[id].implementation || (records[id].custom ? 'custom' : 'mcp-server'),
        officialMcpServer: records[id].officialMcpServer !== false,
        hasSecret: !!records[id].secretEnc,
        custom: records[id].custom
          ? { ...records[id].custom, version: records[id].custom.version || '' } : null,
        lastError: records[id].lastError || '',
        accountEmail: isLive ? (records[id].accountEmail || '') : '',
      };
    }
    for (const [id, entry] of clients) {
      if (!out[id]) {
        const names = entry.tools.map((t) => t.name);
        out[id] = {
          connected: names.length > 0, live: names.length > 0,
          aiUsable: names.length > 0, savedConnected: false, needsReconnect: false,
          connecting: false, enabled: true, tools: names, savedTools: names,
          toolCount: names.length, savedToolCount: names.length,
          disabledTools: [], toolStates: names.map((name) => ({ name, on: true })),
          implementation: (entry.def && entry.def.implementation) || 'mcp-server',
          officialMcpServer: !entry.def || entry.def.officialMcpServer !== false,
          hasSecret: false, custom: null, lastError: '',
        };
      }
    }
    // First-time connect has no saved record yet; still report connecting
    // so the UI loader/detail state stays correct until it settles.
    for (const id of connecting.keys()) {
      if (!out[id]) out[id] = { connected: false, live: false, aiUsable: false, savedConnected: false, needsReconnect: false, connecting: true, connectPhase: connecting.get(id).phase, enabled: true, tools: [], savedTools: [], toolCount: 0, savedToolCount: 0, disabledTools: [], toolStates: [], hasSecret: false, custom: null, lastError: '' };
    }
    return out;
  }

  /* Per-tool on/off, persisted in the store so it survives
     reconnects and restarts (never reset by connect()). */
  function setToolEnabled(id, toolName, enabled) {
    const rec = store.getMcpRecord(id);
    const disabled = new Set(Array.isArray(rec.disabledTools) ? rec.disabledTools : []);
    if (enabled) disabled.delete(toolName); else disabled.add(toolName);
    store.saveMcp(id, { disabledTools: [...disabled] });
    emitStatus();
    return status()[id] || null;
  }

  /* Tools offered to the model, namespaced so servers can't collide. */
  function allTools() {
    const out = [];
    for (const [id, entry] of clients) {
      const rec = store.getMcpRecord(id);
      if (rec.enabled === false) continue;
      const disabled = new Set(Array.isArray(rec.disabledTools) ? rec.disabledTools : []);
      for (const t of entry.tools) {
        if (disabled.has(t.name)) continue;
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
    let tool = allTools().find((t) => t.name === namespacedName);
    if (!tool) {
      // If a persisted MCP wasn't awake yet (e.g., offline startup), reconnect transparently.
      const records = store.getMcpRecords();
      for (const id of Object.keys(records)) {
        if (records[id].connected && !clients.has(id)) {
          await connect(id, { preserveOnFail: true }).catch(() => {});
        }
      }
      tool = allTools().find((t) => t.name === namespacedName);
    }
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

  /* On app start: reconnect what was connected before without wiping saved
     connections if the computer starts offline. */
  async function reconnectAll() {
    const records = store.getMcpRecords();
    const ids = Object.keys(records).filter((id) => records[id].connected);
    await Promise.allSettled(ids.map((id) => connect(id, { preserveOnFail: true })));
    emitStatus();
    return status();
  }

  function addCustom(id, custom, envText, extraSecret) {
    // Env/header values may be secrets: keep them encrypted in the
    // secret store, never in the public custom record.
    const clean = { ...(custom || {}) };
    const secret = { ...(extraSecret || {}) };
    if (clean.env && typeof clean.env === 'object') { secret.env = { ...(secret.env || {}), ...clean.env }; }
    if (clean.headers && typeof clean.headers === 'object') { secret.headers = { ...(secret.headers || {}), ...clean.headers }; }
    delete clean.env;
    delete clean.headers;
    clean.version = clean.version || '';
    store.saveMcp(id, {
      custom: clean,
      connected: false,
      enabled: true,
      tools: [],
      ...(envText || Object.keys(secret).length
        ? { secret: { ...secret, ...(envText ? { value: envText } : {}) } } : {}),
    });
  }

  /* Upload a custom MCP plugin file: validate -> install -> real
   * initialize + tools/list test. Only a server that passes is kept
   * and marked Connected; on any failure the plugin and its record
   * are removed and a clear explained error is thrown. */
  async function uploadPlugin(filePath) {
    let installed;
    try {
      installed = installPlugin({ filePath, dataDir: opts.dataDir });
    } catch (e) {
      const explained = explainMcpError(e);
      const err = new Error(explained.message);
      err.explained = explained;
      err.code = explained.code;
      throw err;
    }
    const secret = {};
    if (installed.secretEnv && Object.keys(installed.secretEnv).length) secret.env = installed.secretEnv;
    if (installed.secretHeaders && Object.keys(installed.secretHeaders).length) secret.headers = installed.secretHeaders;
    addCustom(installed.id, installed.custom, undefined, secret);
    try {
      const r = await connect(installed.id);
      return {
        ok: true, id: installed.id, name: installed.name,
        description: installed.description || '', version: installed.version || '',
        custom: installed.custom, toolCount: r.toolCount, tools: r.tools,
      };
    } catch (e) {
      removeCustom(installed.id);
      const explained = explainMcpError(e, installed.name);
      const err = new Error(explained.message);
      err.explained = explained;
      err.code = explained.code;
      throw err;
    }
  }

  function removeCustom(id) {
    const entry = clients.get(id);
    if (entry) { try { entry.client.close(); } catch { /* noop */ } clients.delete(id); }
    const rec = store.getMcpRecord(id);
    if (rec.custom && rec.custom.type === 'plugin') {
      removePluginFiles(opts.dataDir, rec.custom.pluginId || id);
    }
    if (store.deleteMcp) store.deleteMcp(id);
    else store.saveMcp(id, { connected: false, tools: [], custom: null, secret: null });
    emitStatus();
    return { ok: true };
  }

  /* Kill local servers on quit WITHOUT forgetting they were connected,
     so reconnectAll() can restore them next launch. */
  function closeAll() {
    for (const entry of clients.values()) { try { entry.client.close(); } catch { /* noop */ } }
    clients.clear();
    for (const pending of pendingFirebase.values()) { clearTimeout(pending.timer); try { pending.client.close(); } catch { /* noop */ } }
    pendingFirebase.clear();
  }

  return { connect, cancelConnect, disconnect, status, setToolEnabled, allTools, callTool, reconnectAll, addCustom, uploadPlugin, removeCustom, definitionFor, closeAll };
}

module.exports = {
  createMcpManager, catalogEntry, findSystemBrowser, parseSse, StdioClient, HttpClient, GitHubMcpClient, oauthDiscoveryUrls,
  parseFirebaseLogin, checkNpxAvailable, resetNpxCacheForTests, fetchBounded, waitForOAuthCode,
  PROTOCOL_VERSION, CLIENT_INFO, APP_VERSION, REMOTE, FREE_MCP_IDS, GITHUB_PERMISSIONS_URL, GOOGLE_SERVERS, splitCommand,
};

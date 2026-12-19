'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../src/mcp');
const P = require('../src/providers');
const { createStore } = require('../src/store');

const ctx = { projectPath: '/tmp/proj', homeDir: '/tmp', dataDir: '/tmp' };

test('catalog: local servers map to real commands', () => {
  const fsEntry = M.catalogEntry('filesystem', ctx);
  assert.equal(fsEntry.kind, 'stdio');
  assert.deepEqual(fsEntry.args, ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/proj']);
  assert.equal(M.catalogEntry('memory', ctx).args[1], '@modelcontextprotocol/server-memory');
  assert.equal(M.catalogEntry('firebase', ctx).args.join(' '), '-y firebase-tools@latest mcp');
  const mongo = M.catalogEntry('mongodb', ctx);
  assert.equal(mongo.secret.env, 'MDB_MCP_CONNECTION_STRING');
});

test('puppeteer: uses installed Chrome, skips 280MB download (no login, no stuck loader)', () => {
  // System Chrome present (the normal Windows case): skip download.
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const e = M.catalogEntry('puppeteer', { ...ctx, platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files' }, existsSync: (c) => c === chrome });
  assert.equal(e.kind, 'stdio');
  assert.equal(e.env.PUPPETEER_SKIP_DOWNLOAD, 'true');
  assert.equal(e.env.PUPPETEER_EXECUTABLE_PATH, chrome);
  const launch = JSON.parse(e.env.PUPPETEER_LAUNCH_OPTIONS);
  assert.equal(launch.executablePath, chrome);
  assert.equal(launch.headless, false);
  // Edge fallback when Chrome is absent.
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(M.findSystemBrowser({ platform: 'win32',
    env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
    existsSync: (c) => c === edge }), edge);
  // No system browser: long first-download timeout + honest hint,
  // instead of dying at 180s mid-download with a stuck loader.
  const bare = M.catalogEntry('puppeteer', { ...ctx, platform: 'win32', env: {}, existsSync: () => false });
  assert.ok(!bare.env || !bare.env.PUPPETEER_SKIP_DOWNLOAD);
  assert.ok(bare.initTimeoutMs >= 600000);
  assert.match(bare.connectHint, /no login page/);
  assert.match(bare.connectHint, /install Google Chrome/);
  // UI copy says no login needed.
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /extDef\("puppeteer"[^\n]*no login needed/);
});

test('catalog: remote & free OAuth servers map to real endpoints, unknown stays null', () => {
  assert.equal(M.catalogEntry('github', ctx).kind, 'github-oauth');
  assert.equal(M.catalogEntry('notion', ctx).kind, 'http');
  assert.equal(M.catalogEntry('stripe', ctx).url, 'https://mcp.stripe.com');
  assert.equal(M.catalogEntry('does-not-exist', ctx), null);
  // Mock/guessed endpoints removed: no catalog entry, cannot be connected.
  for (const mock of ['wisprflow', 'railway', 'cpanel', 'looker']) {
    assert.equal(M.catalogEntry(mock, ctx), null, mock);
  }
  // Every MCP shown in Marketplace/Settings must have a real definition.
  for (const id of M.FREE_MCP_IDS) assert.ok(M.catalogEntry(id, ctx), id);
  assert.ok(Array.isArray(M.FREE_MCP_IDS) && M.FREE_MCP_IDS.includes('github') && M.FREE_MCP_IDS.includes('fetch'));
  assert.ok(!M.FREE_MCP_IDS.includes('brave'));
  assert.match(M.GITHUB_PERMISSIONS_URL, /^https:\/\/github\.com\/settings\/connections\/applications\//);
});

test('catalog: Firebase/Playwright/Context7/Slack/Dropbox/Shopify/WordPress/Zapier/MongoDB/PostgreSQL real routes', () => {
  const ten = ['firebase','playwright','context7','slack','dropbox','shopify','wordpress','zapier','mongodb','postgresql'];
  for (const id of ten) {
    assert.ok(M.FREE_MCP_IDS.includes(id), id + ' shown');
    assert.ok(M.catalogEntry(id, ctx), id + ' definition');
  }
  // Firebase: official Firebase CLI MCP (login tool sign-in, no API key).
  assert.equal(M.catalogEntry('firebase', ctx).args.join(' '), '-y firebase-tools@latest mcp');
  // Playwright: local, no login; installed Chrome/Edge chosen, honest hint otherwise.
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const pw = M.catalogEntry('playwright', { ...ctx, platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files' }, existsSync: (c) => c === chrome });
  assert.equal(pw.args.join(' '), '-y @playwright/mcp@latest --browser chrome');
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.match(M.catalogEntry('playwright', { ...ctx, platform: 'win32',
    env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
    existsSync: (c) => c === edge }).args.join(' '), /--browser msedge/);
  const pwBare = M.catalogEntry('playwright', { ...ctx, platform: 'win32', env: {}, existsSync: () => false });
  assert.ok(pwBare.initTimeoutMs >= 600000);
  assert.match(pwBare.connectHint, /no login page/);
  // Context7/WordPress/Zapier: official OAuth endpoints (browser sign-in).
  assert.equal(M.catalogEntry('context7', ctx).url, 'https://mcp.context7.com/mcp/oauth');
  assert.equal(M.catalogEntry('wordpress', ctx).url, 'https://public-api.wordpress.com/wpcom/v2/mcp/v1');
  assert.equal(M.catalogEntry('zapier', ctx).url, 'https://mcp.zapier.com/api/v1/connect');
  // Slack: official endpoint but token-only (no DCR / approved apps only).
  const slack = M.catalogEntry('slack', ctx);
  assert.equal(slack.url, 'https://mcp.slack.com/mcp');
  assert.equal(slack.secret.header, 'Authorization');
  assert.match(slack.secret.help, /does not allow Vertex browser sign-in/);
  // Dropbox: OAuth first, access-token fallback if registration refused.
  const dropbox = M.catalogEntry('dropbox', ctx);
  assert.equal(dropbox.url, 'https://mcp.dropbox.com/mcp');
  assert.ok(!dropbox.secret && dropbox.secretFallback);
  assert.match(dropbox.secretFallback.help, /access token/);
  // Shopify: official Dev MCP, no login, telemetry opted out.
  const shopify = M.catalogEntry('shopify', ctx);
  assert.equal(shopify.args.join(' '), '-y @shopify/dev-mcp@latest');
  assert.equal(shopify.env.OPT_OUT_INSTRUMENTATION, 'true');
  // MongoDB/PostgreSQL: connection-string secrets with clear help.
  assert.equal(M.catalogEntry('mongodb', ctx).secret.env, 'MDB_MCP_CONNECTION_STRING');
  assert.match(M.catalogEntry('mongodb', ctx).secret.help, /Atlas/);
  assert.match(M.catalogEntry('postgresql', ctx).secret.help, /read-only/);
  // UI: all ten visible with real icons/links, honest copy, no mock badges.
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
  for (const id of ten) {
    assert.ok(html.includes('"' + id + '"'), id + ' in UI catalog');
    assert.ok(adapter.includes(id + ': { developer:'), id + ' real links');
  }
  for (const icon of ['playwright','context7','shopify','wordpress','zapier']) {
    assert.match(html, new RegExp('\\n ' + icon + ':"<svg'), icon + ' real icon');
  }
  assert.ok(!html.includes('extDef("mongodb"') || !/extDef\("mongodb"[^\n]*setupRequired/.test(html));
  assert.match(html, /extDef\("shopify"[^\n]*store data stays in Shopify CLI/);
  assert.match(html, /extDef\("slack"[^\n]*own Slack token/);
  assert.match(html, /extDef\("postgresql"[^\n]*read-only/);
  assert.match(adapter, /needsSecret\.help/);
});

test('http token auth: Slack token sent as Bearer, 401 is clear error (no OAuth)', async () => {
  const seen = [];
  const client = new M.HttpClient(M.catalogEntry('slack', ctx), {
    id: 'slack',
    secretValue: 'xoxp-test',
    fetchImpl: async (url, init) => {
      seen.push(init.headers);
      return { status: 401, ok: false, text: async () => '{"error":"invalid_auth"}',
        headers: { get: () => null } };
    },
    openExternal: () => { throw new Error('must not open browser for token auth'); },
  });
  await assert.rejects(() => client.initialize(), /rejected the Slack token/);
  assert.equal(seen[0].Authorization, 'Bearer xoxp-test');
});

test('catalog: Google Workspace MCPs use official endpoints + Google OAuth scopes', () => {
  process.env.VERTEX_GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.VERTEX_GOOGLE_CLIENT_SECRET = 'test-secret';
  try {
    const expected = {
      gmail: 'https://gmailmcp.googleapis.com/mcp/v1self',
      googledrive: 'https://drivemcp.googleapis.com/mcp/v1self',
      googledocs: 'https://docsmcp.googleapis.com/mcp/v1self',
      googlesheets: 'https://sheetsmcp.googleapis.com/mcp/v1self',
      googlecalendar: 'https://calendarmcp.googleapis.com/mcp/v1self',
      googleslides: 'https://slidesmcp.googleapis.com/mcp/v1self',
      googletasks: 'https://tasksmcp.googleapis.com/mcp/v1self',
      googlecontacts: 'https://people.googleapis.com/mcp/v1',
    };
    for (const [id, url] of Object.entries(expected)) {
      const e = M.catalogEntry(id, ctx);
      assert.equal(e.kind, 'http', id);
      assert.equal(e.url, url, id);
      assert.equal(e.oauthPreset.provider, 'google', id);
      assert.equal(e.oauthPreset.clientId, 'test-client-id', id);
      assert.match(e.oauthPreset.scopes, /^https:\/\/www\.googleapis\.com\/auth\//, id);
      assert.ok(M.FREE_MCP_IDS.includes(id), id + ' shown in marketplace');
    }
    assert.match(M.catalogEntry('gmail', ctx).oauthPreset.scopes, /gmail\.modify/);
    assert.match(M.catalogEntry('googlecontacts', ctx).oauthPreset.scopes, /contacts\.readonly/);
    assert.match(M.catalogEntry('googletasks', ctx).oauthPreset.scopes, /auth\/tasks( |$)/);
    // Renderer catalog + allowlist carry all eight (Tasks/Contacts included).
    const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
    const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
    for (const id of Object.keys(expected)) {
      assert.ok(html.includes(`extDef("${id}"`), id + ' in renderer catalog');
      assert.ok(adapter.includes(`'${id}'`), id + ' in adapter allowlist');
    }
  } finally {
    delete process.env.VERTEX_GOOGLE_CLIENT_ID;
    delete process.env.VERTEX_GOOGLE_CLIENT_SECRET;
  }
});

test('google MCP: never Connected before sign-in; preserveOnFail opens no browser', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-google-mcp-'));
  const store = createStore(dir, null);
  let opened = 0;
  const client = new M.HttpClient(
    { kind: 'http', url: 'https://gmailmcp.googleapis.com/mcp/v1self',
      oauthPreset: { provider: 'google', clientId: 'cid', clientSecret: 'sec',
        authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenEndpoint: 'https://oauth2.googleapis.com/token', scopes: 'openid' } },
    { store, id: 'gmail', openExternal: () => { opened += 1; }, preserveOnFail: true });
  await assert.rejects(() => client.initialize(), /Google sign-in needed/);
  assert.equal(opened, 0);
});

test('manager: preserveOnFail keeps connected state on disk across offline reconnects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-persist-'));
  const store = createStore(dir, null);
  store.saveMcp('custom_offline', {
    connected: true,
    tools: ['ping'],
    custom: { name: 'Offline Test', type: 'Remote URL', cmd: 'http://127.0.0.1:1/unreachable-mcp' },
  });
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  await mgr.reconnectAll();
  // Saved state survives for a later retry, but it must NOT claim
  // live connected / AI-usable when reconnect failed.
  assert.equal(store.getMcpPublic().custom_offline.connected, false);
  assert.equal(store.getMcpPublic().custom_offline.savedConnected, true);
  const st = mgr.status().custom_offline;
  assert.equal(st.connected, false);
  assert.equal(st.live, false);
  assert.equal(st.aiUsable, false);
  assert.equal(st.savedConnected, true);
  assert.equal(st.needsReconnect, true);
  assert.deepEqual(st.tools, []);
  assert.deepEqual(st.savedTools, ['ping']);
  assert.equal(mgr.allTools().length, 0);
});

test('oauth discovery: issuer with path uses RFC 8414 well-known insertion (Stripe)', () => {
  // Stripe issuer https://access.stripe.com/mcp 404s on append-style
  // discovery; metadata lives at the inserted well-known URL.
  const urls = M.oauthDiscoveryUrls('https://access.stripe.com/mcp');
  assert.equal(urls[0], 'https://access.stripe.com/.well-known/oauth-authorization-server/mcp');
  assert.ok(urls.includes('https://access.stripe.com/mcp/.well-known/oauth-authorization-server'));
  // Origin-only issuers keep working.
  assert.equal(
    M.oauthDiscoveryUrls('https://mcp.notion.com')[0],
    'https://mcp.notion.com/.well-known/oauth-authorization-server');
});

test('stripe catalog entry is a normal connectable MCP, not setup-required in UI', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const stripeLine = html.split('\n').find((l) => l.includes('extDef("stripe"'));
  assert.ok(stripeLine, 'stripe extDef exists');
  assert.ok(!stripeLine.includes('setupRequired'), 'stripe must not show Setup required');
  assert.ok(!stripeLine.includes('installed:true'), 'stripe must not start installed');
});

test('SSE parsing extracts JSON-RPC messages', () => {
  const text = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n'
    + 'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n';
  const msgs = M.parseSse(text);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].result.ok, true);
});

test('stdio client: initialize + tools/list + tools/call against a fake server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-'));
  const serverPath = path.join(dir, 'fake-mcp.js');
  fs.writeFileSync(serverPath, `
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
        if (msg.method === 'initialize') reply({ protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } });
        else if (msg.method === 'tools/list') reply({ tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] });
        else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: 'echo:' + msg.params.arguments.text }] });
      }
    });
  `);
  const client = new M.StdioClient({ kind: 'stdio', command: process.execPath, args: [serverPath] });
  try {
    const init = await client.initialize();
    assert.equal(init.serverInfo.name, 'fake');
    const tools = await client.listTools();
    assert.equal(tools[0].name, 'echo');
    const result = await client.callTool('echo', { text: 'salam' });
    assert.equal(result.content[0].text, 'echo:salam');
  } finally {
    client.close();
  }
});

test('manager: unknown MCP fails honestly, never fake-connected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-store-'));
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  await assert.rejects(() => mgr.connect('does-not-exist'), /No official MCP server/);
  assert.equal(mgr.status()['does-not-exist'].connected, false);
});

test('manager: mongodb without connection string asks for secret', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-store-'));
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  await assert.rejects(
    () => mgr.connect('mongodb'),
    (e) => e.needsSecret && e.needsSecret.env === 'MDB_MCP_CONNECTION_STRING');
});

test('manager: builtin fetch connects with a real tool', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-store-'));
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  const res = await mgr.connect('fetch');
  assert.equal(res.toolCount, 1);
  assert.equal(mgr.allTools()[0].name, 'mcp__fetch__fetch');
  mgr.disconnect('fetch');
  assert.equal(mgr.status().fetch.connected, false);
});

test('store: MCP secrets encrypted, never public', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-store-'));
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('X' + s),
    decryptString: (b) => b.toString().slice(1),
  };
  const store = createStore(dir, fakeSafe);
  store.saveMcp('mongodb', { connected: true, tools: ['find'], secret: { value: 'mongodb+srv://u:p@host/' } });
  assert.equal(store.getMcpSecret('mongodb').value, 'mongodb+srv://u:p@host/');
  assert.equal(JSON.stringify(store.getMcpPublic()).includes('mongodb+srv'), false);
  const onDisk = fs.readFileSync(path.join(dir, 'vertex-settings.json'), 'utf8');
  assert.equal(onDisk.includes('mongodb+srv://u:p'), false);
});

test('chatWithTools: openai-compatible tool loop', async () => {
  let call = 0;
  const fakeFetch = async (url, opts) => {
    call++;
    const body = JSON.parse(opts.body);
    if (call === 1) {
      assert.equal(body.tools[0].function.name, 'mcp__fetch__fetch');
      return {
        ok: true,
        text: async () => JSON.stringify({
          choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'mcp__fetch__fetch', arguments: '{"url":"https://example.com"}' } }] } }],
        }),
      };
    }
    assert.equal(body.messages.at(-1).role, 'tool');
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: 'Fetched it.' } }] }) };
  };
  const tools = [{ name: 'mcp__fetch__fetch', description: 'fetch', inputSchema: { type: 'object', properties: {} } }];
  const reply = await P.chatWithTools({ id: 'groq' }, 'k', 'm', [{ role: 'user', content: 'fetch example' }],
    tools, async (name, args) => ({ text: 'page text for ' + args.url }), fakeFetch);
  assert.equal(reply, 'Fetched it.');
  assert.equal(call, 2);
});

test('chatWithTools: gemini functionCall loop', async () => {
  let call = 0;
  const fakeFetch = async (url, opts) => {
    call++;
    if (call === 1) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          candidates: [{ content: { parts: [{ functionCall: { name: 'mcp__fetch__fetch', args: { url: 'https://example.com' } } }] } }],
        }),
      };
    }
    const body = JSON.parse(opts.body);
    assert.ok(body.contents.at(-1).parts[0].functionResponse);
    return { ok: true, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Done.' }] } }] }) };
  };
  const tools = [{ name: 'mcp__fetch__fetch', description: 'fetch', inputSchema: { type: 'object', properties: {} } }];
  const reply = await P.chatWithTools({ id: 'gemini' }, 'k', 'gemini-2.5-flash',
    [{ role: 'user', content: 'fetch' }], tools, async () => ({ text: 'ok' }), fakeFetch);
  assert.equal(reply, 'Done.');
});

test('chatWithTools: claude tool_use loop', async () => {
  let call = 0;
  const fakeFetch = async () => {
    call++;
    if (call === 1) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          content: [{ type: 'tool_use', id: 't1', name: 'mcp__fetch__fetch', input: { url: 'https://example.com' } }],
        }),
      };
    }
    return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text: 'All done.' }] }) };
  };
  const tools = [{ name: 'mcp__fetch__fetch', description: 'fetch', inputSchema: { type: 'object', properties: {} } }];
  const reply = await P.chatWithTools({ id: 'claude' }, 'k', 'claude-sonnet-4-5',
    [{ role: 'user', content: 'fetch' }], tools, async () => ({ text: 'ok' }), fakeFetch);
  assert.equal(reply, 'All done.');
});

test('github oauth redirect_uri host is localhost to match registered callback', async () => {
  const { githubAuthorize } = require('../src/github-oauth');
  let authUrl = '';
  const promise = githubAuthorize({
    scope: 'read:user',
    openExternal: (u) => { authUrl = u; },
    fetchImpl: async () => ({ json: async () => ({ access_token: 'tok' }) }),
  });
  await new Promise((r) => setTimeout(r, 50));
  const url = new URL(authUrl);
  const redirect = url.searchParams.get('redirect_uri');
  assert.match(redirect, /^http:\/\/localhost:\d+\/callback$/);
  const cb = new URL(redirect);
  cb.searchParams.set('code', 'abc');
  cb.searchParams.set('state', url.searchParams.get('state'));
  await fetch(cb);
  assert.equal(await promise, 'tok');
});

test('MCP connect loader: connecting state, detail has no Add, Connected after', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
  // Refresh hook adapter calls must exist (missing hook left loader stuck).
  assert.ok(html.includes('window.__vertexRefreshCust=function()'));
  // Marketplace/detail/settings render spinner instead of Add/Connect.
  assert.ok(html.includes('e.connecting'));
  assert.ok(html.includes('aria-label="Connecting '));
  assert.ok(adapter.includes('ext.connecting = true;'));
  assert.ok(adapter.includes('ext.connecting = false;'));
  assert.ok(adapter.includes('refreshMcpViews();'));
  // Connected label replaces loader after success.
  assert.ok(html.includes('e.connected?"Connected"'));
});

test('chat/project delete asks with confirmation popup', () => {
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
  assert.ok(adapter.includes("'Delete chat?'"));
  assert.ok(adapter.includes("'Delete project?'"));
  assert.ok(adapter.includes('window.__vertexConfirm('));
  assert.ok(!adapter.includes("window.confirm('Delete conversation"));
});

/* ---------------- custom MCP plugin upload ---------------- */
const PLUGIN = require('../src/mcp-plugin');
const FAKE_SERVER = `
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
      if (msg.method === 'initialize') reply({ protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'my-plugin', version: '1.0.0' } });
      else if (msg.method === 'tools/list') reply({ tools: [{ name: 'hello', description: 'Say hello', inputSchema: { type: 'object', properties: {} } }] });
      else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: 'hello from plugin' }] });
    }
  });
`;
function makeZip(entries) {
  // Minimal stored-entry zip writer for tests.
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}
function pluginMgr() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-plugin-'));
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  return { dir, store, mgr };
}

test('plugin upload: valid .js MCP server validates, connects, tools usable, remove cleans up', async () => {
  const { dir, store, mgr } = pluginMgr();
  const file = path.join(dir, 'my-hello-mcp.js');
  fs.writeFileSync(file, FAKE_SERVER);
  const res = await mgr.uploadPlugin(file);
  assert.equal(res.ok, true);
  assert.equal(res.toolCount, 1);
  assert.deepEqual(res.tools, ['hello']);
  assert.equal(mgr.status()[res.id].connected, true);
  assert.equal(store.getMcpRecord(res.id).custom.type, 'plugin');
  const call = await mgr.callTool(`mcp__${res.id}__hello`, {});
  assert.equal(call.text, 'hello from plugin');
  const pluginDir = path.join(dir, 'mcp-plugins', res.id);
  assert.ok(fs.existsSync(path.join(pluginDir, 'server.js')));
  mgr.removeCustom(res.id);
  assert.equal(fs.existsSync(pluginDir), false);
  assert.equal(store.getMcpRecord(res.id).custom, undefined);
});

test('plugin upload: non-MCP file and unsupported type fail with clear errors, nothing kept', async () => {
  const { dir, mgr } = pluginMgr();
  const bad = path.join(dir, 'random.js');
  fs.writeFileSync(bad, 'console.log("just a script");\n');
  await assert.rejects(() => mgr.uploadPlugin(bad), (e) => {
    assert.equal(e.code, 'NOT_AN_MCP_SERVER');
    assert.match(e.explained.message, /does not look like an MCP server/);
    assert.match(e.explained.hint, /MCP SDK/);
    return true;
  });
  const exe = path.join(dir, 'plugin.exe');
  fs.writeFileSync(exe, 'MZ fake');
  await assert.rejects(() => mgr.uploadPlugin(exe), (e) => e.code === 'UNSUPPORTED_TYPE');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'mcp-plugins')), []);
});

test('plugin upload: server with no tools is rejected and removed, not fake-connected', async () => {
  const { dir, store, mgr } = pluginMgr();
  const file = path.join(dir, 'empty-mcp.js');
  fs.writeFileSync(file, FAKE_SERVER.replace(
    "reply({ tools: [{ name: 'hello', description: 'Say hello', inputSchema: { type: 'object', properties: {} } }] })",
    'reply({ tools: [] })'));
  await assert.rejects(() => mgr.uploadPlugin(file), (e) => {
    assert.equal(e.code, 'NO_TOOLS');
    assert.match(e.explained.hint, /at least one tool/);
    return true;
  });
  assert.deepEqual(Object.keys(store.getMcpRecords()), []);
});

test('plugin upload: .json mcpServers config connects; bad configs explain the problem', async () => {
  const { dir, mgr } = pluginMgr();
  const serverFile = path.join(dir, 'cfg-server.js');
  fs.writeFileSync(serverFile, FAKE_SERVER);
  const cfg = path.join(dir, 'my-config.json');
  fs.writeFileSync(cfg, JSON.stringify({
    mcpServers: { 'Config MCP': { command: process.execPath, args: [serverFile], env: { API_KEY: 'secret-value' } } },
  }));
  const res = await mgr.uploadPlugin(cfg);
  assert.equal(res.name, 'Config MCP');
  assert.equal(res.toolCount, 1);
  // Env secret is encrypted in the secret store, not in the public record.
  const rec = JSON.stringify(mgr.status()[res.id]);
  assert.equal(rec.includes('secret-value'), false);
  mgr.removeCustom(res.id);

  const multi = path.join(dir, 'multi.json');
  fs.writeFileSync(multi, JSON.stringify({ mcpServers: { a: { url: 'https://a.example.com/mcp' }, b: { url: 'https://b.example.com/mcp' } } }));
  await assert.rejects(() => mgr.uploadPlugin(multi), (e) => /contains 2 servers/.test(e.message));
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ not json');
  await assert.rejects(() => mgr.uploadPlugin(broken), (e) => e.code === 'BAD_JSON');
  const noCmd = path.join(dir, 'nocmd.json');
  fs.writeFileSync(noCmd, JSON.stringify({ name: 'Nothing' }));
  await assert.rejects(() => mgr.uploadPlugin(noCmd), (e) => /neither "command" nor "url"/.test(e.message));
});

test('plugin upload: .zip package with package.json connects; missing deps/entry/traversal explained', async () => {
  const { dir, mgr } = pluginMgr();
  const good = path.join(dir, 'hello-plugin.zip');
  fs.writeFileSync(good, makeZip({
    'package.json': JSON.stringify({ name: 'hello-plugin', version: '2.0.0', main: 'server.js', description: 'Hello tools' }),
    'server.js': FAKE_SERVER,
  }));
  const res = await mgr.uploadPlugin(good);
  assert.equal(res.name, 'hello-plugin');
  assert.equal(res.version, '2.0.0');
  assert.equal(res.toolCount, 1);
  mgr.removeCustom(res.id);

  const deps = path.join(dir, 'deps-plugin.zip');
  fs.writeFileSync(deps, makeZip({
    'package.json': JSON.stringify({ name: 'deps-plugin', main: 'server.js', dependencies: { 'left-pad': '^1.0.0' } }),
    'server.js': FAKE_SERVER,
  }));
  await assert.rejects(() => mgr.uploadPlugin(deps), (e) => {
    assert.equal(e.code, 'DEPS_MISSING');
    assert.match(e.explained.hint, /node_modules/);
    return true;
  });

  const noEntry = path.join(dir, 'no-entry.zip');
  fs.writeFileSync(noEntry, makeZip({ 'readme.txt': 'hello' }));
  await assert.rejects(() => mgr.uploadPlugin(noEntry), (e) => e.code === 'ENTRY_NOT_FOUND');

  const evil = path.join(dir, 'evil.zip');
  fs.writeFileSync(evil, makeZip({ '../evil.js': FAKE_SERVER }));
  await assert.rejects(() => mgr.uploadPlugin(evil), (e) => e.code === 'UNSAFE_ZIP');
  assert.equal(fs.existsSync(path.join(dir, 'evil.js')), false);
});

test('plugin upload UI + real MCP links are wired', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  assert.ok(html.includes('id="mcpUploadPlugin"'));
  assert.ok(html.includes('Upload custom MCP plugin'));
  assert.ok(html.includes('Upload plugin'));
  assert.ok(preload.includes('uploadPlugin'));
  assert.ok(adapter.includes('REAL_MCP_LINKS'));
  assert.ok(adapter.includes('uploadMcpPlugin'));
  // Invented Google server URLs from the design catalog are overridden.
  assert.ok(!adapter.includes('https://mcp.googleapis.com/'));
  for (const id of M.FREE_MCP_IDS) {
    assert.ok(adapter.includes(`${id}: { developer:`), id + ' has real links');
  }
  // Current official endpoints.
  assert.equal(M.REMOTE.atlassian, 'https://mcp.atlassian.com/v2/mcp');
  assert.equal(M.REMOTE.netlify, 'https://mcp.netlify.com/mcp');
  // Hostinger: official remote MCP, browser OAuth (verified live:
  // 401 + resource metadata + dynamic registration endpoint).
  assert.equal(M.REMOTE.hostinger, 'https://mcp.hostinger.com');
  assert.ok(M.FREE_MCP_IDS.includes('hostinger'));
  assert.equal(M.catalogEntry('hostinger', ctx).url, 'https://mcp.hostinger.com');
  assert.ok(adapter.includes('hostinger: { developer:'));
  assert.ok(html.includes('marketItem("hostinger"'));
  assert.ok(!html.includes('https://mcp.hostinger.com/mcp')); // guessed path removed
  assert.deepEqual(M.splitCommand('npx -y "my server" --flag'), ['npx', '-y', 'my server', '--flag']);
  assert.equal(PLUGIN.explainMcpError(new Error('MCP initialize timed out after 30s'), 'X').code, 'NO_RESPONSE');
});

test('catalog: exactly 37 MCPs, dead sqlite/brave/gitlab/jira defs removed, version from package.json', () => {
  assert.equal(M.FREE_MCP_IDS.length, 37);
  for (const dead of ['sqlite', 'brave', 'gitlab', 'jira']) {
    assert.equal(M.catalogEntry(dead, ctx), null, dead);
    assert.ok(!M.FREE_MCP_IDS.includes(dead), dead);
  }
  const pkg = require('../package.json');
  assert.equal(pkg.version, '0.1.1');
  assert.equal(M.CLIENT_INFO.version, pkg.version);
  // Honest internal naming: built-ins are not official MCP servers.
  assert.equal(M.catalogEntry('fetch', ctx).officialMcpServer, false);
  assert.equal(M.catalogEntry('fetch', ctx).implementation, 'vertex-built-in-fetch');
  assert.equal(M.catalogEntry('github', ctx).officialMcpServer, false);
  assert.equal(M.catalogEntry('github', ctx).implementation, 'vertex-github-api');
});

test('manager: per-tool on/off persists across disconnect/reconnect, never reset', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-toolstate-'));
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  await mgr.connect('fetch');
  assert.equal(mgr.allTools().length, 1);
  mgr.setToolEnabled('fetch', 'fetch', false);
  assert.equal(mgr.allTools().length, 0);
  assert.deepEqual(mgr.status().fetch.toolStates, [{ name: 'fetch', on: false }]);
  assert.equal(mgr.status().fetch.aiUsable, false);
  mgr.disconnect('fetch');
  await mgr.connect('fetch');
  assert.deepEqual(mgr.status().fetch.disabledTools, ['fetch']);
  assert.deepEqual(mgr.status().fetch.toolStates, [{ name: 'fetch', on: false }]);
  assert.equal(mgr.allTools().length, 0);
  mgr.setToolEnabled('fetch', 'fetch', true);
  assert.equal(mgr.allTools().length, 1);
  mgr.disconnect('fetch');
});

test('manager: custom server with zero tools is not connected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-zero-'));
  const serverPath = path.join(dir, 'zero.js');
  fs.writeFileSync(serverPath, `
    let buf='';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data',(c)=>{buf+=c;let i;while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!line)continue;const m=JSON.parse(line);const reply=(r)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r})+'\\n');if(m.method==='initialize')reply({protocolVersion:'2025-03-26',capabilities:{},serverInfo:{name:'zero',version:''}});else if(m.method==='tools/list')reply({tools:[]});}});
  `);
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  mgr.addCustom('custom_zero', { name: 'Zero', type: 'command', command: `${process.execPath} ${serverPath}` });
  await assert.rejects(() => mgr.connect('custom_zero'), /no tools/);
  assert.equal(mgr.status().custom_zero.connected, false);
  assert.equal(mgr.status().custom_zero.custom.version, ''); // never invented 1.0.0
});

test('firebase: metadata probe off, tools/list gets init budget, login result parsed', async () => {
  const e = M.catalogEntry('firebase', ctx);
  assert.equal(e.env.METADATA_SERVER_DETECTION, 'none');
  assert.equal(e.firebaseLogin, true);
  // listTools must not die at a hardcoded 60s (Firebase tools/list
  // stalls on the GCP metadata probe; loader spun, no website opened).
  const client = new M.StdioClient({ kind: 'stdio', command: 'npx', args: [], initTimeoutMs: 600000 }, '');
  let seenTimeout = 0;
  client.request = async (method, params, timeoutMs) => { seenTimeout = timeoutMs; return { tools: [{ name: 'firebase_login' }] }; };
  await client.listTools();
  assert.equal(seenTimeout, 600000);
  const login = M.parseFirebaseLogin({ content: [{ type: 'text', text: 'Please visit this URL to login: https://auth.firebase.tools/login?code_challenge=x&session=abc\nYour session ID is: 23485\n' }] });
  assert.match(login.url, /^https:\/\/auth\.firebase\.tools\/login\?/);
  assert.equal(login.sessionId, '23485');
  const done = M.parseFirebaseLogin({ content: [{ type: 'text', text: 'Logged in as user@example.com' }] });
  assert.equal(done.email, 'user@example.com');
  assert.equal(done.url, '');
  // Ambiguous result (no URL, no account) is not a sign-in.
  const ambiguous = M.parseFirebaseLogin({ content: [{ type: 'text', text: 'ok' }] });
  assert.equal(ambiguous.email, '');
  assert.equal(ambiguous.url, '');
  // Connect must verify sign-in every time (incl. auto-reconnect),
  // never fall through to Connected, and show the verified account.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'mcp.js'), 'utf8');
  assert.match(src, /FIREBASE_SIGNIN_REQUIRED/);
  assert.match(src, /login\.isError \|\| !login\.email/);
  assert.doesNotMatch(src, /def\.firebaseLogin && !connectOpts\.preserveOnFail/);
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
  assert.match(adapter, /connected' \+ \(ext\.accountEmail \? ' as ' \+ ext\.accountEmail/);
});

test('remote OAuth: hung discovery times out, browser failure is fast, cancel works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-oauth-'));
  const store = createStore(dir, null);
  const mk = (fetchImpl, openExternal, signal) => new M.HttpClient(
    { kind: 'http', url: 'https://mcp.example.com/mcp' },
    { store, id: 'notion', fetchImpl, openExternal, signal, oauthTimeoutMs: 300 });
  const res401 = { status: 401, ok: false, headers: { get: (h) => h === 'www-authenticate' ? 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"' : null }, text: async () => '' };
  // Discovery fetch that never answers must not spin forever.
  const hung = mk(async (url, init) => {
    if (String(url).endsWith('/mcp')) return res401;
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  }, () => {});
  const t0 = Date.now();
  await assert.rejects(() => hung.authorize(res401), /timed out/);
  assert.ok(Date.now() - t0 < 5000, 'bounded discovery');
  // Browser that cannot open fails fast with a clear message.
  const metaFetch = async (url) => {
    if (String(url).includes('oauth-protected-resource')) return { ok: true, json: async () => ({ authorization_servers: ['https://auth.example.com'], scopes_supported: ['read'] }) };
    if (String(url).includes('.well-known')) return { ok: true, json: async () => ({ authorization_endpoint: 'https://auth.example.com/authorize', token_endpoint: 'https://auth.example.com/token', registration_endpoint: 'https://auth.example.com/register' }) };
    if (String(url).includes('/register')) return { ok: true, status: 201, json: async () => ({ client_id: 'cid' }) };
    throw new Error('unexpected ' + url);
  };
  const noBrowser = mk(metaFetch, () => { throw new Error('no browser'); });
  await assert.rejects(() => noBrowser.authorize(res401), /could not open your browser/);
  // Cancel while waiting in the browser rejects promptly.
  const controller = new AbortController();
  let openedUrl = '';
  const waiting = mk(metaFetch, (u) => { openedUrl = u; }, controller.signal);
  const promise = waiting.authorize(res401);
  await new Promise((r) => setTimeout(r, 100));
  assert.match(openedUrl, /^https:\/\/auth\.example\.com\/authorize\?/);
  controller.abort();
  await assert.rejects(promise, /cancelled/);
});

test('manager: cancelConnect stops a connecting MCP; missing Node fails fast and clear', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-mcp-cancel-'));
  const store = createStore(dir, null);
  const mgr = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir, checkNpx: () => false });
  await assert.rejects(() => mgr.connect('firebase'), /Node\.js is not installed/);
  assert.equal(mgr.status().firebase.connecting, false);
  // Cancel a slow local server connect.
  const slowPath = path.join(dir, 'slow.js');
  fs.writeFileSync(slowPath, 'setTimeout(() => {}, 60000);\n');
  const mgr2 = M.createMcpManager({ store, openExternal: () => {}, homeDir: dir, dataDir: dir });
  mgr2.addCustom('custom_slow', { name: 'Slow', type: 'command', command: `${process.execPath} ${slowPath}` });
  const promise = mgr2.connect('custom_slow');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(mgr2.status().custom_slow.connecting, true);
  assert.ok(mgr2.status().custom_slow.connectPhase.length > 0);
  mgr2.cancelConnect('custom_slow');
  await assert.rejects(promise, /cancelled/);
  assert.equal(mgr2.status().custom_slow.connecting, false);
});

test('github authorize always asks account picker (no silent auto-login)', async () => {
  const { githubAuthorize } = require('../src/github-oauth');
  let authUrl = '';
  const promise = githubAuthorize({
    scope: 'repo read:user user:email',
    openExternal: (u) => { authUrl = u; },
    fetchImpl: async () => ({ json: async () => ({ access_token: 'tok' }) }),
  });
  await new Promise((r) => setTimeout(r, 50));
  const url = new URL(authUrl);
  assert.equal(url.searchParams.get('prompt'), 'select_account');
  const cb = new URL(url.searchParams.get('redirect_uri'));
  cb.searchParams.set('code', 'abc');
  cb.searchParams.set('state', url.searchParams.get('state'));
  await fetch(cb);
  assert.equal(await promise, 'tok');
  // Adapter/main wiring: phase banner, Cancel, Firebase code prompt.
  const adapter = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'adapter.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.ok(adapter.includes('renderMcpConnectingBanner'));
  assert.ok(adapter.includes('data-mcp-cancel'));
  assert.ok(adapter.includes('needsFirebaseCode'));
  assert.ok(adapter.includes('session ID'));
  assert.ok(preload.includes('cancelConnect'));
  assert.ok(main.includes('mcp:cancelConnect'));
  assert.ok(main.includes('needsFirebaseCode'));
});

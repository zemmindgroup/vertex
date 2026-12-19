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

test('catalog: remote & free OAuth servers map to real endpoints, unknown stays null', () => {
  assert.equal(M.catalogEntry('github', ctx).kind, 'github-oauth');
  assert.equal(M.catalogEntry('notion', ctx).kind, 'http');
  assert.equal(M.catalogEntry('stripe', ctx).url, 'https://mcp.stripe.com');
  assert.equal(M.catalogEntry('does-not-exist', ctx), null);
  // Mock/guessed endpoints removed: no catalog entry, cannot be connected.
  for (const mock of ['hostinger', 'wisprflow', 'railway', 'cpanel', 'looker']) {
    assert.equal(M.catalogEntry(mock, ctx), null, mock);
  }
  // Every MCP shown in Marketplace/Settings must have a real definition.
  for (const id of M.FREE_MCP_IDS) assert.ok(M.catalogEntry(id, ctx), id);
  assert.ok(Array.isArray(M.FREE_MCP_IDS) && M.FREE_MCP_IDS.includes('github') && M.FREE_MCP_IDS.includes('fetch'));
  assert.ok(!M.FREE_MCP_IDS.includes('mongodb') && !M.FREE_MCP_IDS.includes('brave'));
  assert.match(M.GITHUB_PERMISSIONS_URL, /^https:\/\/github\.com\/settings\/connections\/applications\//);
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
  assert.equal(store.getMcpPublic().custom_offline.connected, true);
  assert.equal(mgr.status().custom_offline.connected, true);
  assert.equal(mgr.status().custom_offline.live, false);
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

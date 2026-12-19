'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../src/providers');
const { BUILTIN_TOOLS, createBuiltinExecutor, resolveToolPermission, defaultToolPermissionsForPreset } = require('../src/agent-tools');

const FORBIDDEN = ['$schema', '$ref', '$defs', 'definitions', 'additionalProperties',
  'propertyNames', 'exclusiveMinimum', 'exclusiveMaximum', 'pattern', 'anyOf', 'oneOf', 'allOf'];
function assertNoForbidden(node, where) {
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    assert.ok(!FORBIDDEN.includes(k), `forbidden key ${k} at ${where}`);
    assertNoForbidden(v, where + '.' + k);
  }
}

test('gemini schema sanitizer strips Notion-like JSON Schema keywords', () => {
  const notionLike = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      parent: { $ref: '#/$defs/parent' },
      title: { type: ['string', 'null'], pattern: '^.+$', propertyNames: { maxLength: 3 } },
      count: { type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 10 },
      mode: { anyOf: [{ type: 'string', enum: ['a', 'b'] }, { type: 'null' }] },
      blocks: { type: 'array', items: { $ref: '#/$defs/block' } },
      meta: { allOf: [{ $ref: '#/$defs/meta' }, { type: 'object', properties: { extra: { type: 'boolean' } } }] },
    },
    required: ['parent', 'missing'],
    $defs: {
      parent: { type: 'object', additionalProperties: false, properties: { page_id: { type: 'string' } }, required: ['page_id'] },
      block: { type: 'object', properties: { type: { type: 'string' }, text: { oneOf: [{ type: 'string' }, { type: 'number' }] } } },
      meta: { type: 'object', properties: { id: { type: 'string' } } },
    },
  };
  const out = P.geminiParameters(notionLike);
  assertNoForbidden(out, 'root');
  assert.equal(out.type, 'object');
  assert.equal(out.properties.parent.properties.page_id.type, 'string');
  assert.equal(out.properties.title.type, 'string');
  assert.equal(out.properties.title.nullable, true);
  assert.deepEqual(out.properties.mode.enum, ['a', 'b']);
  assert.equal(out.properties.blocks.items.type, 'object');
  assert.equal(out.properties.meta.properties.id.type, 'string');
  assert.equal(out.properties.meta.properties.extra.type, 'boolean');
  assert.deepEqual(out.required, ['parent']);
});

test('gemini parameters always a valid object schema', () => {
  assert.deepEqual(P.geminiParameters(null), { type: 'object', properties: {} });
  assert.deepEqual(P.geminiParameters({ type: 'string' }), { type: 'object', properties: {} });
});

test('builtin tools execute inside the project folder only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-agent-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello vertex\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  const ex = createBuiltinExecutor({ getRoot: () => dir, homeDir: dir, onOutput: () => {} });
  assert.match((await ex.execute('read_file', { path: 'a.txt' })).text, /hello vertex/);
  assert.equal((await ex.execute('read_file', { path: '.env' })).isError, true);
  assert.equal((await ex.execute('read_file', { path: '../outside.txt' })).isError, true);
  assert.match((await ex.execute('search_files', { query: 'vertex' })).text, /a\.txt:1/);
  const w = await ex.execute('write_file', { path: 'sub/b.txt', content: 'one\ntwo\n' });
  assert.equal(w.change.added, 2);
  const e = await ex.execute('edit_file', { path: 'sub/b.txt', oldText: 'two', newText: 'three' });
  assert.equal(e.change.path, 'sub/b.txt');
  assert.equal(fs.readFileSync(path.join(dir, 'sub/b.txt'), 'utf8'), 'one\nthree\n');
  const t = await ex.execute('run_terminal', { command: 'echo vertex-terminal-ok' });
  assert.match(t.text, /vertex-terminal-ok/);
  assert.ok(BUILTIN_TOOLS.every((tool) => tool.inputSchema && tool.description));
});

test('image extraction, find_files, copy/move, delete, and plan_tasks tools', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-img-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(path.join(dir, 'assets', 'logo.png'), pngBytes);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello');
  let capturedPlan = null;
  const ex = createBuiltinExecutor({
    getRoot: () => dir, homeDir: dir, onOutput: () => {},
    onPlan: (tasks) => { capturedPlan = tasks; },
  });
  const found = await ex.execute('find_files', { imagesOnly: true });
  assert.match(found.text, /assets\/logo\.png/);
  assert.ok(!found.text.includes('notes.txt'));
  const shown = await ex.execute('show_image', { path: 'assets/logo.png' });
  assert.ok(shown.image && shown.image.dataUrl.startsWith('data:image/png;base64,'));
  const readImg = await ex.execute('read_file', { path: 'assets/logo.png' });
  assert.ok(readImg.image && readImg.image.path === 'assets/logo.png');
  const copied = await ex.execute('copy_or_move_file', { from: 'assets/logo.png', to: 'out/logo-copy.png', mode: 'copy' });
  assert.equal(fs.existsSync(path.join(dir, 'out', 'logo-copy.png')), true);
  assert.ok(copied.image && copied.image.path === 'out/logo-copy.png');
  const del = await ex.execute('delete_file', { path: 'out/logo-copy.png' });
  assert.equal(fs.existsSync(path.join(dir, 'out', 'logo-copy.png')), false);
  assert.match(del.text, /Deleted/);
  const plan = await ex.execute('plan_tasks', { tasks: [{ title: 'Find logo', status: 'done' }, { title: 'Run Expo', status: 'in_progress' }] });
  assert.equal(capturedPlan.length, 2);
  assert.equal(plan.plan[1].status, 'in_progress');
});

test('resolveToolPermission respects Request Review, Default, Auto, Turbo presets and explicit overrides', () => {
  const byName = (n) => BUILTIN_TOOLS.find((t) => t.name === n);
  const mcpTool = { name: 'github__list_issues', serverId: 'github', toolName: 'list_issues', builtin: false };

  // Turbo: acts without asking first
  assert.equal(resolveToolPermission(byName('read_file'), { preset: 'Turbo' }), 'allow');
  assert.equal(resolveToolPermission(byName('edit_file'), { preset: 'Turbo' }), 'allow');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Turbo' }, { command: 'rm -rf tmp' }), 'allow');
  assert.equal(resolveToolPermission(byName('delete_file'), { preset: 'Turbo' }), 'allow');
  assert.equal(resolveToolPermission(byName('stop_terminal'), { preset: 'Turbo' }), 'allow');
  assert.equal(resolveToolPermission(mcpTool, { preset: 'Turbo' }), 'allow');

  // Auto: allows safe commands & edits, asks for destructive commands and file deletion
  assert.equal(resolveToolPermission(byName('edit_file'), { preset: 'Auto' }), 'allow');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Auto' }, { command: 'npx expo start' }), 'allow');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Auto' }, { command: 'rm -rf dist' }), 'ask');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Auto' }, { command: 'git push --force' }), 'ask');
  assert.equal(resolveToolPermission(byName('delete_file'), { preset: 'Auto' }), 'ask');

  // Default (and legacy Balanced): reads & stops auto-allow; edits, terminal, deletes, MCP ask
  assert.equal(resolveToolPermission(byName('read_file'), { preset: 'Default' }), 'allow');
  assert.equal(resolveToolPermission(byName('stop_terminal'), { preset: 'Default' }), 'allow');
  assert.equal(resolveToolPermission(byName('edit_file'), { preset: 'Default' }), 'ask');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Balanced' }), 'ask');
  assert.equal(resolveToolPermission(byName('delete_file'), { preset: 'Default' }), 'ask');
  assert.equal(resolveToolPermission(mcpTool, { preset: 'Default' }), 'ask');

  // Request Review (and legacy Cautious): asks before every tool except internal plan_tasks
  assert.equal(resolveToolPermission(byName('plan_tasks'), { preset: 'Request Review' }), 'allow');
  assert.equal(resolveToolPermission(byName('read_file'), { preset: 'Request Review' }), 'ask');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Cautious' }), 'ask');
  assert.equal(resolveToolPermission(byName('stop_terminal'), { preset: 'Request Review' }), 'ask');

  // Explicit Tool Permissions overrides win over preset defaults
  assert.equal(resolveToolPermission(byName('delete_file'), { preset: 'Turbo', toolPermissions: { del: 'Deny' } }), 'deny');
  assert.equal(resolveToolPermission(byName('run_terminal'), { preset: 'Default', toolPermissions: { term: 'Allow' } }), 'allow');
  assert.deepEqual(defaultToolPermissionsForPreset('Turbo'), { read: 'Allow', edit: 'Allow', term: 'Allow', del: 'Allow' });
});

test('fetch_webpage extracts HTML details without needing a project, and read_file returns line-range metadata', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-web-'));
  fs.writeFileSync(path.join(dir, 'sample.js'), 'line1\nline2\nline3\nline4\n');
  const fakeFetch = async (url) => ({
    ok: true,
    url,
    headers: { get: () => 'text/html; charset=utf-8' },
    text: async () => '<html><head><title>Vertex Demo</title><meta name="description" content="AI workspace"></head><body><h1>Welcome</h1><p>Hello world</p><a href="/docs">Docs</a></body></html>',
  });
  // Works even when getRoot() returns null (No Project)
  const exNoProj = createBuiltinExecutor({ getRoot: () => null, homeDir: dir, onOutput: () => {}, fetchImpl: fakeFetch });
  const web = await exNoProj.execute('fetch_webpage', { url: 'https://example.com' });
  assert.match(web.text, /Title: Vertex Demo/);
  assert.match(web.text, /Description: AI workspace/);
  assert.match(web.text, /H1: Welcome/);
  assert.match(web.text, /Docs -> https:\/\/example\.com\/docs/);
  assert.equal(web.meta.kind, 'web');
  assert.equal(web.meta.host, 'example.com');

  const exProj = createBuiltinExecutor({ getRoot: () => dir, homeDir: dir, onOutput: () => {} });
  const slice = await exProj.execute('read_file', { path: 'sample.js', startLine: 2, endLine: 3 });
  assert.equal(slice.text, 'line2\nline3');
  assert.equal(slice.meta.startLine, 2);
  assert.equal(slice.meta.endLine, 3);
  assert.equal(slice.meta.verb, 'Analyzed');
});

test('system-wide run_terminal outside project folder always requires permission even in Turbo mode', () => {
  const runTool = BUILTIN_TOOLS.find((t) => t.name === 'run_terminal');
  const projRoot = path.join(os.tmpdir(), 'my-proj');
  assert.equal(resolveToolPermission(runTool, { preset: 'Turbo' }, { command: 'npm install', cwd: 'frontend' }, projRoot), 'allow');
  assert.equal(resolveToolPermission(runTool, { preset: 'Turbo' }, { command: 'dir', cwd: os.homedir() }, projRoot), 'ask');
  assert.equal(resolveToolPermission(runTool, { preset: 'Turbo' }, { command: 'cd .. && dir' }, projRoot), 'ask');
  assert.equal(resolveToolPermission(runTool, { preset: 'Turbo' }, { command: 'node -v' }, null), 'ask');
});

test('fetch_webpage extracts live visual design system (theme-color, external CSS tokens, fonts, nav) and rollback tracks empty/deleted files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-design-'));
  const fakeFetch = async (url) => {
    if (String(url).endsWith('/styles.css')) {
      return {
        ok: true,
        url,
        headers: { get: () => 'text/css' },
        text: async () => ':root { --brand: #6366f1; --surface: #0f172a; } body { font-family: "Inter", sans-serif; color: #f8fafc; }',
      };
    }
    return {
      ok: true,
      url,
      headers: { get: () => 'text/html; charset=utf-8' },
      text: async () => '<!doctype html><html><head><title>Nova UI</title><meta name="theme-color" content="#0f172a">'
        + '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;700&display=swap">'
        + '<link rel="stylesheet" href="/styles.css"></head>'
        + '<body><header class="site-header"><a href="/">Nova</a><a href="/pricing">Pricing</a><button>Get Started</button></header>'
        + '<main><section id="hero"><h1>Build Faster</h1></section></main><footer>Footer</footer></body></html>',
    };
  };
  const ex = createBuiltinExecutor({ getRoot: () => dir, homeDir: dir, onOutput: () => {}, fetchImpl: fakeFetch });
  const web = await ex.execute('fetch_webpage', { url: 'https://nova.example.com' });
  assert.match(web.text, /Visual & Design System:/);
  assert.match(web.text, /Theme Color: #0f172a/);
  assert.match(web.text, /Plus Jakarta Sans/);
  assert.match(web.text, /--brand: #6366f1/);
  assert.match(web.text, /Header \/ Nav Items: Nova · Pricing · \[CTA: Get Started\]/);
  assert.match(web.text, /<header \.site-header>/);

  // Empty existing file rollback tracking + delete_file rollback metadata
  fs.writeFileSync(path.join(dir, 'empty.txt'), '');
  const w = await ex.execute('write_file', { path: 'empty.txt', content: 'filled\n' });
  assert.equal(w.change.existed, true);
  assert.equal(w.change.before, '');
  const d = await ex.execute('delete_file', { path: 'empty.txt' });
  assert.equal(d.change.existed, true);
  assert.equal(d.change.before, 'filled\n');
});

test('run_terminal detects already-running healthy server and supports parallel second port on request', async () => {
  const { createTerminal, parseRequestedPort, scanLocalPorts } = require('../src/terminal');
  assert.equal(parseRequestedPort('npx vite --port 5174'), 5174);
  assert.equal(parseRequestedPort('PORT=3001 npm start'), 3001);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-multiport-'));
  fs.writeFileSync(path.join(dir, 'server.js'), `
const http = require('http');
const idx = process.argv.indexOf('--port');
const reqPort = idx >= 0 ? Number(process.argv[idx + 1]) : 0;
const s = http.createServer((req, res) => { res.writeHead(200); res.end('PORT_OK_' + s.address().port); });
s.listen(reqPort, '127.0.0.1', () => { console.log('Local: http://127.0.0.1:' + s.address().port); });
`);
  const term = createTerminal({ getRoot: () => dir, homeDir: dir });
  const ex = createBuiltinExecutor({ getRoot: () => dir, homeDir: dir, terminal: term, onOutput: () => {} });
  try {
    // 1. Start first server
    const r1 = await ex.execute('run_terminal', { command: 'node server.js', background: true });
    assert.match(r1.text, /VERIFIED LIVE/);
    const port1 = r1.server.port;
    assert.ok(port1 > 0);

    // 2. Live port scanner detects it
    const scanned = await scanLocalPorts([port1]);
    assert.equal(scanned.length, 1);
    assert.equal(scanned[0].healthy, true);

    // 3. Calling start again WITHOUT restart or new port reports ALREADY RUNNING instead of duplicating/killing
    const rDup = await ex.execute('run_terminal', { command: 'node server.js', background: true });
    assert.match(rDup.text, /ALREADY RUNNING \(VERIFIED LIVE\)/);
    assert.equal(term.listServers().length, 1);

    // 4. Requesting a DIFFERENT explicit port in the SAME folder keeps #1 running and starts #2 in parallel!
    const port2 = port1 + 1;
    const r2 = await ex.execute('run_terminal', { command: `node server.js --port ${port2}`, background: true });
    assert.match(r2.text, /VERIFIED LIVE/);
    assert.equal(term.listServers().length, 2);

    const ls = await ex.execute('list_servers', {});
    assert.match(ls.text, new RegExp(String(port1)));
    assert.match(ls.text, new RegExp(String(port2)));
  } finally {
    await term.stopServer();
  }
});

test('unknown/missing permission preset never defaults to Turbo', () => {
  const { normalizePermissionPreset } = require('../src/agent-tools');
  assert.equal(normalizePermissionPreset(undefined), 'Request Review');
  assert.equal(normalizePermissionPreset(''), 'Request Review');
  assert.equal(normalizePermissionPreset('garbage'), 'Request Review');
  assert.equal(normalizePermissionPreset('Turbo'), 'Turbo');
  const edit = BUILTIN_TOOLS.find((t) => t.name === 'edit_file');
  assert.equal(resolveToolPermission(edit, {}), 'ask');
  assert.equal(resolveToolPermission(edit, { preset: 'whatever' }), 'ask');
  assert.deepEqual(defaultToolPermissionsForPreset('whatever'), { read: 'Ask', edit: 'Ask', term: 'Ask', del: 'Ask' });
});

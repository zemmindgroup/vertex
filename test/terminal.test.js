'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shellSpec, isServerCommand, parseServerInfo, parseTerminalInsights, qrSvg, createTerminal, createQueue } = require('../src/terminal');
const { createChatStore } = require('../src/chats');

test('windows shell is cmd.exe so && works (no PowerShell ParserError)', () => {
  const spec = shellSpec('cd frontend && npm start', 'win32');
  assert.match(spec.cmd, /cmd\.exe$/i);
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(spec.args[3], 'cd frontend && npm start');
});

test('server command detection', () => {
  assert.equal(isServerCommand('cd frontend && npx expo start'), true);
  assert.equal(isServerCommand('npm run dev'), true);
  assert.equal(isServerCommand('npm start'), true);
  assert.equal(isServerCommand('npm run build'), false);
  assert.equal(isServerCommand('git status'), false);
});

test('expo ready line + exp url parsing (including ANSI codes)', () => {
  const out = '\x1b[32mStarting Metro Bundler\x1b[0m\nWaiting on http://localhost:8082\n› Metro waiting on \x1b[4mexp://192.168.1.5:8082\x1b[0m\n';
  const info = parseServerInfo(out, 'npx expo start');
  assert.equal(info.ready, true);
  assert.equal(info.url, 'http://localhost:8082');
  assert.equal(info.expUrl, 'exp://192.168.1.5:8082');
  assert.equal(info.port, 8082);
  assert.equal(parseServerInfo('compiling...').ready, false);
});

test('qr svg generated locally', () => {
  const svg = qrSvg('exp://192.168.1.5:8081');
  assert.match(svg, /^<svg/);
  assert.match(svg, /<rect/);
});

test('queue fifo', () => {
  const q = createQueue();
  q.push('a'); q.push('b');
  assert.equal(q.size, 2);
  assert.equal(q.shift(), 'a');
  assert.equal(q.peek(), 'b');
});

test('terminal cwd persists across cd and commands run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-term-'));
  fs.mkdirSync(path.join(dir, 'frontend'));
  const term = createTerminal({ getRoot: () => dir, homeDir: dir });
  const r1 = await term.run('cd frontend');
  assert.equal(r1.code, 0);
  assert.equal(term.currentCwd(), path.join(dir, 'frontend'));
  const r2 = await term.run(process.platform === 'win32' ? 'cd' : 'pwd');
  assert.match(r2.output, /frontend/);
});

test('background server returns on ready, stop kills it, restart stops previous', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-srv-'));
  const scriptFile = path.join(dir, 'fake-server.js');
  fs.writeFileSync(scriptFile, "console.log('Waiting on http://localhost:18099');console.log('exp://127.0.0.1:18099');setInterval(function(){},1000);\n");
  const events = [];
  const term = createTerminal({ getRoot: () => dir, homeDir: dir, onEvent: (ev) => events.push(ev) });
  const res = await term.startServer(`node "${scriptFile}"`, { readyTimeoutMs: 15000 });
  assert.equal(res.ok, true);
  assert.equal(res.expUrl, 'exp://127.0.0.1:18099');
  assert.ok(res.qrSvg.includes('<svg'));
  assert.ok(events.some((e) => e.type === 'server' && e.server.expUrl === 'exp://127.0.0.1:18099'));
  assert.equal(term.listServers().length, 1);
  const res2 = await term.startServer(`node "${scriptFile}"`, { readyTimeoutMs: 15000 });
  assert.equal(res2.stoppedPrevious.length, 1);
  assert.equal(term.listServers().length, 1);
  const stopped = await term.stopServer();
  assert.equal(stopped.stopped.length, 1);
  assert.equal(term.listServers().length, 0);
});

test('chat roundtrip: user+assistant survive reopening store', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-chats-'));
  const a = createChatStore(dir);
  const conv = a.createConversation({ title: 'hi', projectName: 'Sazgar' });
  a.appendMessage(conv.id, { role: 'user', text: 'can you see my mcps conected?' });
  a.appendMessage(conv.id, { role: 'assistant', text: 'Yes — Notion connected, 65 tools.' });
  const b = createChatStore(dir); // simulate app restart
  const loaded = b.getState().conversations.find((c) => c.id === conv.id);
  assert.equal(loaded.messages.length, 2);
  assert.equal(loaded.messages[0].role, 'user');
  assert.equal(loaded.messages[1].role, 'assistant');
  assert.match(loaded.messages[1].text, /Notion/);
});

test('terminal insights detect auth links and prompts while ignoring npm/docs spam', () => {
  const out = [
    'added 120 packages from https://registry.npmjs.org/react',
    '12 packages are looking for funding: https://opencollective.com/vite',
    'See https://vitejs.dev/guide/ and https://github.com/vitejs/vite/issues/1',
    'Visit https://auth.example.com/device to sign in',
    '? Port 8081 is already in use. Use port 8082 instead? (Y/n)',
  ].join('\n');
  const info = parseTerminalInsights(out);
  assert.deepEqual(info.links, ['https://auth.example.com/device']);
  assert.match(info.prompt, /Use port 8082 instead/);
});

test('regular web dev server omits QR code and broken mobile link (Expo-only QR)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-web-srv-'));
  const scriptFile = path.join(dir, 'fake-vite.js');
  fs.writeFileSync(scriptFile, [
    'const http = require("http");',
    'const s = http.createServer((req, res) => { res.writeHead(200); res.end("<html>OK</html>"); });',
    's.listen(0, "127.0.0.1", () => {',
    '  const p = s.address().port;',
    '  console.log("  VITE v5.0.0  ready in 200 ms");',
    '  console.log("  Local:   http://127.0.0.1:" + p + "/");',
    '  console.log("  Network: http://192.168.1.55:" + p + "/");',
    '});',
  ].join('\n'));
  const term = createTerminal({ getRoot: () => dir, homeDir: dir });
  try {
    const res = await term.startServer(`node "${scriptFile}"`, { readyTimeoutMs: 5000 });
    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    assert.equal(res.httpStatus, 200);
    assert.match(res.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(res.expUrl, null);
    assert.equal(res.qrSvg, null);
    assert.equal(res.networkUrl, null);
  } finally {
    await term.stopServer();
  }
});

test('stopAll stops running foreground command cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-stop-'));
  const scriptFile = path.join(dir, 'hold.js');
  fs.writeFileSync(scriptFile, 'console.log("holding"); setInterval(function(){}, 1000);\n');
  const term = createTerminal({ getRoot: () => dir, homeDir: dir });
  const running = term.run(`node "${scriptFile}"`, { timeoutMs: 15000 });
  await new Promise((r) => setTimeout(r, 250));
  const stopped = await term.stopAll();
  assert.equal(stopped.stoppedCommand, true);
  const res = await running;
  assert.notEqual(res.code, 0);
});

test('isServerCommand ignores build/install commands and recognizes backend/prefixed dev servers', () => {
  assert.equal(isServerCommand('npx vite build'), false);
  assert.equal(isServerCommand('npm install vite'), false);
  assert.equal(isServerCommand('node --check server.js'), false);
  assert.equal(isServerCommand('npm run build'), false);
  assert.equal(isServerCommand('npm --prefix frontend run dev'), true);
  assert.equal(isServerCommand('node backend/server.js'), true);
  assert.equal(isServerCommand('python manage.py runserver'), true);
});

test('real HTTP server stays alive after chat AbortSignal, supports multi-server, and catches post-banner crashes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-live-srv-'));
  const feDir = path.join(dir, 'frontend');
  const beDir = path.join(dir, 'backend');
  fs.mkdirSync(feDir); fs.mkdirSync(beDir);
  const mkHttp = (label) => `
const http = require('http');
const s = http.createServer((req, res) => { res.writeHead(200); res.end('${label}'); });
s.listen(0, '127.0.0.1', () => {
  console.log('Local: http://127.0.0.1:' + s.address().port);
});
`;
  fs.writeFileSync(path.join(feDir, 'server.js'), mkHttp('FE_OK'));
  fs.writeFileSync(path.join(beDir, 'server.js'), mkHttp('BE_OK'));
  fs.writeFileSync(path.join(dir, 'crash.js'), `
console.log('Local: http://127.0.0.1:19991');
setTimeout(() => { console.error('FATAL CRASH'); process.exit(1); }, 80);
`);

  const term = createTerminal({ getRoot: () => dir, homeDir: dir });
  try {
    // 1. Start frontend with an AbortController and abort AFTER startServer resolves — server MUST stay alive!
    const ctrl = new AbortController();
    const fe = await term.startServer('node server.js', { cwd: feDir, signal: ctrl.signal, readyTimeoutMs: 10000 });
    assert.equal(fe.ok, true);
    assert.equal(fe.verified, true);
    assert.equal(fe.httpStatus, 200);
    ctrl.abort(); // Simulate chat turn ending / later interruption
    await new Promise((r) => setTimeout(r, 150));

    // 2. Start backend simultaneously — BOTH servers MUST stay alive and verified!
    const be = await term.startServer('node server.js', { cwd: beDir, readyTimeoutMs: 10000 });
    assert.equal(be.ok, true);
    assert.equal(be.verified, true);
    assert.equal(be.httpStatus, 200);

    const live = await term.verifyServers();
    assert.equal(live.length, 2);
    assert.ok(live.every((s) => s.alive && s.reachable && s.httpStatus === 200));

    // 3. Server that prints a URL and crashes immediately MUST return ok: false!
    const bad = await term.startServer(`node "${path.join(dir, 'crash.js')}"`, { cwd: dir, readyTimeoutMs: 5000 });
    assert.equal(bad.ok, false);
    assert.equal(bad.exited, true);
    assert.match(bad.output, /FATAL CRASH/);

    // 4. Server returning HTTP 404 (e.g. Vite missing index.html) MUST return ok: false, verified: false, pageBroken: true!
    fs.writeFileSync(path.join(dir, 'srv404.js'), `
const http = require('http');
const s = http.createServer((req, res) => { res.writeHead(404); res.end('Not Found'); });
s.listen(0, '127.0.0.1', () => { console.log('Local: http://127.0.0.1:' + s.address().port); });
`);
    const broken = await term.startServer(`node "${path.join(dir, 'srv404.js')}"`, { cwd: dir, readyTimeoutMs: 5000 });
    assert.equal(broken.ok, false);
    assert.equal(broken.verified, false);
    assert.equal(broken.pageBroken, true);
    assert.equal(broken.httpStatus, 404);

    // 5. Starting a different command in the SAME cwd stops the previous server in that cwd (prevents vite:command-lock)
    const replaced = await term.startServer('node server.js --alt', { cwd: feDir, readyTimeoutMs: 5000 });
    assert.equal(replaced.stoppedPrevious.length, 1);
  } finally {
    await term.stopServer();
  }
});

test('probe: HTTP error status and TCP-only are never healthy', async () => {
  const http = require('http');
  const { probeServerLive } = require('../src/terminal');
  const srv = http.createServer((req, res) => { res.writeHead(500); res.end('boom'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const httpProbe = await probeServerLive(`http://127.0.0.1:${port}/`, port, 1500);
    assert.equal(httpProbe.reachable, true);
    assert.equal(httpProbe.healthy, false);
    assert.equal(httpProbe.statusCode, 500);
    const tcpProbe = await probeServerLive(null, port, 1500);
    assert.equal(tcpProbe.reachable, true);
    assert.equal(tcpProbe.healthy, false);
  } finally { srv.close(); }
});

test('stopServer only reports stopped after the process is actually dead (SIGTERM-ignoring server)', async () => {
  if (process.platform === 'win32') return; // taskkill /F path
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-stubborn-'));
  const script = path.join(dir, 'stubborn.js');
  fs.writeFileSync(script, [
    "process.on('SIGTERM', () => {});",
    "const http = require('http');",
    "const s = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });",
    "s.listen(0, '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + s.address().port));",
  ].join('\n'));
  const term = createTerminal({ getRoot: () => dir, homeDir: dir });
  const res = await term.startServer(`node "${script}"`, { readyTimeoutMs: 8000 });
  assert.equal(res.ok, true);
  const t0 = Date.now();
  const stopped = await term.stopServer(undefined, { timeoutMs: 6000 });
  assert.deepEqual(stopped.failed, []);
  assert.equal(stopped.stopped.length, 1);
  assert.equal(term.listServers().length, 0);
  // It had to escalate past SIGTERM, so this cannot be instant-fake.
  assert.ok(Date.now() - t0 >= 1000, 'stop waited for real death');
});

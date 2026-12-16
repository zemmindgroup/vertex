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

test('terminal insights detect links and interactive prompts', () => {
  const out = 'Visit https://auth.example.com/device to sign in\n? Port 8081 is already in use. Use port 8082 instead? (Y/n)\n';
  const info = parseTerminalInsights(out);
  assert.deepEqual(info.links, ['https://auth.example.com/device']);
  assert.match(info.prompt, /Use port 8082 instead/);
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

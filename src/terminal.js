'use strict';
/* Real terminal + dev-server management.
   Windows commands run through cmd.exe (supports &&, unlike
   PowerShell 5.1). Long-running dev servers are kept as managed
   background processes: start returns once the server reports ready,
   stop kills the whole process tree. Emits live events so both the
   sidebar Terminal panel and chat cards stay in sync in real time. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const qrcode = require('./qrcode');

function shellSpec(command, platform = process.platform) {
  if (platform === 'win32') {
    // cmd.exe: && works, npm/npx .cmd shims resolve, no ParserError.
    return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] };
  }
  return { cmd: process.env.SHELL || '/bin/bash', args: ['-lc', command] };
}

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;
function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

const SERVER_RE = /\b(expo\s+(start|go)|metro|vite|next\s+(dev|start)|nuxt\s+dev|webpack(-dev-server|\s+serve)|react-scripts\s+start|ng\s+serve|astro\s+dev|remix\s+dev|gatsby\s+develop|http-server|serve\s+-|live-server|nodemon|tsx\s+watch|ts-node-dev|flask\s+run|uvicorn|gunicorn|rails\s+(s|server)|php\s+artisan\s+serve|dotnet\s+watch|hugo\s+server|jekyll\s+serve|npm\s+(run\s+)?(dev|start|serve)|yarn\s+(dev|start|serve)|pnpm\s+(dev|start|serve)|bun\s+(run\s+)?(dev|start))\b/i;
function isServerCommand(command) {
  return SERVER_RE.test(String(command || ''));
}

function getLanIp() {
  try {
    const nets = os.networkInterfaces();
    let fallback = null;
    for (const [name, list] of Object.entries(nets || {})) {
      for (const iface of list || []) {
        if (!iface || iface.family !== 'IPv4' || iface.internal) continue;
        if (/wi-?fi|wlan|ethernet|en\d/i.test(name)) return iface.address;
        if (!fallback) fallback = iface.address;
      }
    }
    return fallback;
  } catch { return null; }
}

function parseServerInfo(output, command = '') {
  const text = stripAnsi(output);
  const exp = text.match(/exp:\/\/[^\s"'<>|]+/i);
  const waiting = text.match(/Waiting on\s+(https?:\/\/[^\s"'<>|]+)/i);
  const network = text.match(/(?:Network|On Your Network|LAN)[^\n]*?(https?:\/\/\d{1,3}(?:\.\d{1,3}){3}:\d+[^\s"'<>|]*)/i);
  const local = text.match(/(?:Local|ready|listening|started|running)[^\n]*?(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d+[^\s"'<>|]*)/i)
    || text.match(/(https?:\/\/(?:localhost|127\.0\.0\.1):\d+[^\s"'<>|]*)/);
  const portMatch = text.match(/(?:port|:)(\d{4,5})\b/i);
  const url = (waiting && waiting[1]) || (local && local[1]) || null;
  const networkUrl = (network && network[1]) ? network[1].replace(/[.,)]$/, '') : null;
  const port = url ? Number((url.match(/:(\d+)/) || [])[1]) || null
    : (portMatch ? Number(portMatch[1]) : null);
  let expUrl = exp ? exp[0].replace(/[.,)]$/, '') : null;
  const isExpo = /\b(expo|metro)\b/i.test(String(command || '')) || /Metro (Bundler|waiting)|Logs for your project/i.test(text);
  const ready = !!(expUrl || waiting || networkUrl || url
    || /Metro (Bundler|waiting)|Web Bundled|Logs for your project|ready in \d|compiled successfully|✓ Ready|listening on|Server running|started server|Local:\s+http|Running on http/i.test(text));
  if (!expUrl && isExpo && ready && port) {
    const ip = getLanIp();
    if (ip) expUrl = `exp://${ip}:${port}`;
  }
  return {
    ready,
    expUrl,
    url: url ? url.replace(/[.,)]$/, '') : null,
    networkUrl,
    port,
  };
}

function parseTerminalInsights(output) {
  const text = stripAnsi(output);
  const lines = text.split(/\r?\n/);
  const links = [];
  const seen = new Set();
  const junkHostRe = /(?:npmjs\.org|registry\.npmjs|yarnpkg\.com|pnpm\.io|nodejs\.org|github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull|blob|tree|releases)|opencollective\.com|github\.com\/sponsors|funding|docs\.|developer\.mozilla\.org|vitejs\.dev|reactjs\.org|react\.dev|nextjs\.org|tailwindcss\.com|stackoverflow\.com|localhost|127\.0\.0\.1|0\.0\.0\.0)/i;
  const authUrlRe = /(?:auth|login|signin|sign-in|device|oauth|authorize|verify|activate|consent|ngrok|trycloudflare|localtunnel|loca\.lt|expo\.dev\/accounts|github\.com\/login\/device)/i;
  const authLineRe = /\b(?:visit|open|go to|sign in|log in|login|authorize|authenticate|verify|device code|enter code|one-time code)\b/i;
  for (const line of lines) {
    const rawLinks = line.match(/(?:https?|exp):\/\/[^\s"'<>|)\]]+/gi) || [];
    for (const raw of rawLinks) {
      const clean = raw.replace(/[.,;:!?)]+$/, '');
      if (!clean || seen.has(clean)) continue;
      if (junkHostRe.test(clean)) continue;
      if (!authUrlRe.test(clean) && !authLineRe.test(line)) continue;
      seen.add(clean);
      links.push(clean);
    }
  }
  const tail = lines.map((l) => l.trim()).filter(Boolean).slice(-6).join('\n');
  let prompt = null;
  if (/\([yY]\/[nN]\)|\[[yY]\/[nN]\]|proceed\??|continue\??|press enter|press any key|use port \d+ instead|\? .+\(Y\/n\)/i.test(tail)) {
    prompt = tail.split('\n').slice(-2).join(' ').slice(0, 240);
  } else if (/enter (?:your )?(?:password|token|api ?key|code|otp|pin)|one-time code|device code|verification code|open (?:this )?(?:url|link) in your browser|visit https?:\/\//i.test(tail)) {
    prompt = tail.split('\n').slice(-2).join(' ').slice(0, 240);
  } else if (/EADDRINUSE|port \d+ .*already in use/i.test(tail)) {
    prompt = tail.split('\n').slice(-2).join(' ').slice(0, 240);
  }
  return { links: links.slice(0, 6), prompt };
}

function qrSvg(text, size = 220) {
  try {
    const qr = qrcode(0, 'M');
    qr.addData(String(text));
    qr.make();
    const n = qr.getModuleCount();
    const cell = size / (n + 8);
    let rects = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) {
          rects += `<rect x="${((c + 4) * cell).toFixed(1)}" y="${((r + 4) * cell).toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}"/>`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
  } catch { return null; }
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }); } catch { /* ignore */ }
  } else {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill('SIGTERM'); } catch { /* ignore */ } }
    setTimeout(() => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ } }, 3000).unref();
  }
}

/* One shared session: cwd + live log persist across side-terminal + AI commands. */
function createTerminal({ getRoot, homeDir, onChunk, onEvent } = {}) {
  let cwd = null;
  const servers = new Map(); // id -> {id,command,cwd,proc,output,info,startedAt}
  let seq = 0;
  let log = '';
  let activeCommand = null; // currently executing foreground command
  let activeProc = null;
  let lastNotifiedLinks = new Set();
  let lastNotifiedPrompt = '';

  function checkAndEmitInsights(fullText, source, command) {
    const { links, prompt } = parseTerminalInsights(fullText);
    const freshLinks = links.filter((u) => !lastNotifiedLinks.has(u));
    if (freshLinks.length) {
      freshLinks.forEach((u) => lastNotifiedLinks.add(u));
      emitEvent({ type: 'links', links: freshLinks, source, command });
    }
    if (prompt && prompt !== lastNotifiedPrompt) {
      lastNotifiedPrompt = prompt;
      emitEvent({ type: 'prompt', prompt, source, command });
    }
  }

  function emitEvent(ev) {
    if (ev.type === 'chunk' && ev.chunk) {
      log = (log + ev.chunk).slice(-80000);
    } else if (ev.type === 'start' && ev.command) {
      const header = `\n${ev.cwd || ''}> ${ev.command}\n`;
      log = (log + header).slice(-80000);
    }
    if (onEvent) {
      try { onEvent(ev); } catch { /* ignore listener errors */ }
    }
  }

  function currentCwd() {
    const root = getRoot && getRoot();
    if (!cwd || !fs.existsSync(cwd)) cwd = root || homeDir || process.cwd();
    return cwd;
  }
  function setCwd(dir) {
    if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) { cwd = dir; return true; }
    return false;
  }
  // Track a leading `cd X &&` / standalone `cd X` so cwd persists.
  function applyCd(command) {
    const m = String(command).trim().match(/^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s&;|]+))\s*(?:&&|;)\s*([\s\S]+)$/i);
    const solo = String(command).trim().match(/^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s&;|]+))\s*$/i);
    const target = m ? (m[1] || m[2] || m[3]) : solo ? (solo[1] || solo[2] || solo[3]) : null;
    if (!target) return { command, cdOnly: false };
    const dest = path.isAbsolute(target) ? target : path.join(currentCwd(), target);
    if (!setCwd(dest)) return { command, cdOnly: false, cdError: `cd: no such folder: ${target}` };
    if (solo) return { command: null, cdOnly: true };
    return { command: m[4], cdOnly: false };
  }

  function spawnCommand(command, runCwd, { isServer = false } = {}) {
    const spec = shellSpec(command);
    const isWin = process.platform === 'win32';
    const spawnArgs = isWin
      ? ['/d', '/s', '/c', '"' + String(command) + '"']
      : spec.args;
    const env = {
      ...process.env,
      FORCE_COLOR: '0',
      NO_COLOR: '1',
      EXPO_NO_TELEMETRY: '1',
      EXPO_NO_DOCTOR: '1',
    };
    // Avoid CI=1 for dev servers so Expo prints LAN exp:// URLs and stays interactive-friendly.
    if (!isServer) env.CI = '1';
    else delete env.CI;
    return spawn(spec.cmd, spawnArgs, {
      cwd: runCwd, windowsHide: true,
      windowsVerbatimArguments: isWin,
      detached: !isWin,
      env,
    });
  }

  function serverPayload(server, info) {
    // Only generate a QR code for genuine Expo Go (exp://) servers — never for regular web dev servers.
    const qrTarget = info.expUrl || null;
    return {
      id: server.id,
      command: server.command,
      cwd: server.cwd,
      url: info.url,
      expUrl: info.expUrl,
      networkUrl: info.expUrl ? info.networkUrl : null,
      port: info.port,
      ready: !!info.ready,
      running: !server.exited,
      qrSvg: qrTarget ? qrSvg(qrTarget) : null,
    };
  }

  function run(command, { onOutput, timeoutMs = 180000, signal, source = 'ai', cwd: overrideCwd } = {}) {
    if (overrideCwd && !setCwd(overrideCwd)) {
      const msg = `Invalid working directory: ${overrideCwd}`;
      emitEvent({ type: 'start', command, cwd: currentCwd(), source, running: false });
      emitEvent({ type: 'chunk', chunk: msg + '\n', source });
      emitEvent({ type: 'end', command, cwd: currentCwd(), code: 1, source, running: false });
      return Promise.resolve({ code: 1, output: msg, cwd: currentCwd() });
    }
    const applied = applyCd(command);
    const runCwd = currentCwd();
    if (applied.cdError) {
      emitEvent({ type: 'start', command, cwd: runCwd, source, running: true });
      emitEvent({ type: 'chunk', chunk: applied.cdError + '\n', source });
      emitEvent({ type: 'end', command, cwd: runCwd, code: 1, source, running: false });
      return Promise.resolve({ code: 1, output: applied.cdError, cwd: runCwd });
    }
    if (applied.cdOnly) {
      emitEvent({ type: 'start', command, cwd: runCwd, source, running: false });
      emitEvent({ type: 'end', command, cwd: runCwd, code: 0, source, running: false });
      return Promise.resolve({ code: 0, output: '', cwd: runCwd });
    }
    return new Promise((resolve) => {
      activeCommand = { command, cwd: runCwd, source, startedAt: Date.now() };
      lastNotifiedLinks = new Set();
      lastNotifiedPrompt = '';
      emitEvent({ type: 'start', command, cwd: runCwd, source, running: true });
      const proc = spawnCommand(applied.command, runCwd, { isServer: false });
      activeProc = proc;
      let out = '';
      let done = false;
      const finish = (code, note) => {
        if (done) return; done = true; clearTimeout(timer);
        if (note) emitEvent({ type: 'chunk', chunk: note + '\n', source });
        if (activeProc === proc) activeProc = null;
        activeCommand = null;
        emitEvent({ type: 'end', command, cwd: runCwd, code, source, running: false });
        const insights = parseTerminalInsights(out);
        resolve({ code, output: out + (note || ''), cwd: runCwd, links: insights.links, prompt: insights.prompt });
      };
      const timer = setTimeout(() => { killTree(proc); finish(-1, '\n[Vertex: command timed out]'); }, timeoutMs);
      const onAbort = () => { killTree(proc); finish(-2, '\n[Vertex: stopped by user]'); };
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const emit = (d) => {
        const text = stripAnsi(String(d));
        out = (out + text).slice(-200000);
        if (onOutput) onOutput(text);
        if (onChunk) onChunk(text);
        emitEvent({ type: 'chunk', chunk: text, source, command });
        checkAndEmitInsights(out, source, command);
      };
      proc.stdout.on('data', emit);
      proc.stderr.on('data', emit);
      proc.on('error', (err) => finish(-1, String(err.message || err)));
      proc.on('close', (code) => finish(code == null ? -1 : code));
    });
  }

  async function startServer(command, { onOutput, onProgress, readyTimeoutMs = 35000, source = 'ai', cwd: overrideCwd, signal } = {}) {
    // One dev server at a time: stop any previous before starting.
    const stopped = [];
    for (const s of [...servers.values()]) { await stopServer(s.id); stopped.push(s.command); }
    if (overrideCwd && !setCwd(overrideCwd)) {
      return { ok: false, output: `Invalid working directory: ${overrideCwd}`, cwd: currentCwd() };
    }
    const applied = applyCd(command);
    const runCwd = currentCwd();
    if (applied.cdError) return { ok: false, output: applied.cdError, cwd: runCwd };
    const cmd = applied.command || command;
    const id = 'srv' + (++seq);
    emitEvent({ type: 'start', command, cwd: runCwd, source, isServer: true, serverId: id, running: true });
    const proc = spawnCommand(cmd, runCwd, { isServer: true });
    const server = { id, command, cwd: runCwd, proc, output: '', info: {}, startedAt: Date.now(), exited: false, exitCode: null };
    servers.set(id, server);
    return new Promise((resolve) => {
      let settled = false;
      let lastSig = '';
      const notifyServerState = (info) => {
        const payload = serverPayload(server, info);
        const sig = `${payload.ready}|${payload.url || ''}|${payload.expUrl || ''}|${payload.networkUrl || ''}|${payload.running}`;
        if (sig === lastSig) return;
        lastSig = sig;
        server.info = info;
        emitEvent({ type: 'server', server: payload, source });
        if (onProgress) {
          try { onProgress(payload); } catch { /* ignore */ }
        }
      };
      const settle = (extra) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (server._grace) { clearTimeout(server._grace); server._grace = null; }
        const info = parseServerInfo(server.output, command);
        server.info = info;
        const payload = serverPayload(server, info);
        if (!server.exited && (payload.url || payload.expUrl || payload.networkUrl)) notifyServerState(info);
        resolve({
          ok: !server.exited, id, command, cwd: runCwd, stoppedPrevious: stopped,
          url: payload.url, expUrl: payload.expUrl, networkUrl: payload.networkUrl, port: payload.port,
          qrSvg: payload.qrSvg,
          output: server.output.slice(-12000), ...extra,
        });
      };
      if (signal) {
        const onAbort = () => { killTree(proc); server.exited = true; servers.delete(id); settle({ ok: false, ready: false, note: 'Stopped by user.' }); };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(() => settle({ ready: parseServerInfo(server.output, command).ready, note: 'Server is still starting in background (check Terminal panel).' }), readyTimeoutMs);
      const emit = (d) => {
        const text = stripAnsi(String(d));
        server.output = (server.output + text).slice(-60000);
        if (onOutput) onOutput(text);
        if (onChunk) onChunk(text);
        emitEvent({ type: 'chunk', chunk: text, source, command, serverId: id });
        checkAndEmitInsights(server.output, source, command);
        const info = parseServerInfo(server.output, command);
        if (info.url || info.expUrl || info.networkUrl) notifyServerState(info);
        // Expo: wait briefly for exp:// URL after Waiting line, or settle immediately when expUrl is present.
        if (info.ready && info.expUrl) settle({ ready: true });
        else if (info.ready && /Waiting on/i.test(server.output)) {
          if (!server._grace) server._grace = setTimeout(() => settle({ ready: true }), 1800);
        } else if (info.ready && !/expo|metro/i.test(command)) {
          if (info.url) settle({ ready: true });
          else if (!server._grace) server._grace = setTimeout(() => settle({ ready: true }), 600);
        }
      };
      proc.stdout.on('data', emit);
      proc.stderr.on('data', emit);
      proc.on('error', (err) => { server.output += String(err.message || err); server.exited = true; settle({ ready: false }); });
      proc.on('close', (code) => {
        server.exited = true; server.exitCode = code;
        servers.delete(id);
        emitEvent({ type: 'serverStopped', serverId: id, command, exitCode: code });
        settle({ ready: false, exited: true, exitCode: code });
      });
    });
  }

  function stopServer(id) {
    const targets = id ? [servers.get(id)].filter(Boolean) : [...servers.values()];
    if (!targets.length) return Promise.resolve({ stopped: [] });
    return Promise.all(targets.map((s) => new Promise((resolve) => {
      servers.delete(s.id);
      if (s.exited || s.proc.exitCode !== null) {
        emitEvent({ type: 'serverStopped', serverId: s.id, command: s.command });
        return resolve(s.command);
      }
      const t = setTimeout(() => resolve(s.command), 4000);
      s.proc.once('close', () => { clearTimeout(t); resolve(s.command); });
      killTree(s.proc);
      emitEvent({ type: 'serverStopped', serverId: s.id, command: s.command });
    }))).then((stopped) => ({ stopped }));
  }

  function listServers() {
    return [...servers.values()].map((s) => {
      const info = parseServerInfo(s.output, s.command);
      return serverPayload(s, info);
    });
  }

  function stopActive() {
    if (!activeProc) return false;
    const proc = activeProc;
    const cmd = activeCommand ? activeCommand.command : '';
    activeProc = null;
    activeCommand = null;
    killTree(proc);
    emitEvent({ type: 'chunk', chunk: '\n[Vertex: stopped by user]\n', source: 'user' });
    emitEvent({ type: 'end', command: cmd, cwd: currentCwd(), code: -2, source: 'user', running: false });
    return true;
  }

  async function stopAll() {
    const stoppedCmd = stopActive();
    const res = await stopServer();
    return { stoppedCommand: stoppedCmd, stoppedServers: res.stopped || [] };
  }

  function sendInput(text) {
    const target = activeProc || ([...servers.values()][0] && [...servers.values()][0].proc);
    if (!target || !target.stdin || !target.stdin.writable) return false;
    const data = String(text ?? '');
    target.stdin.write(data.endsWith('\n') ? data : data + '\n');
    emitEvent({ type: 'chunk', chunk: data + '\n', source: 'user' });
    return true;
  }

  function getLog() { return log; }
  function getActiveCommand() { return activeCommand ? { ...activeCommand } : null; }
  function clearLog() { log = ''; }

  return {
    run, startServer, stopServer, stopActive, stopAll, sendInput,
    listServers, currentCwd, setCwd, getLog, getActiveCommand, clearLog,
  };
}

/* Tiny FIFO queue used by the renderer queue logic tests. */
function createQueue() {
  const items = [];
  return {
    push(item) { items.push(item); return items.length; },
    shift() { return items.shift() || null; },
    peek() { return items[0] || null; },
    clear() { items.length = 0; },
    get size() { return items.length; },
    list() { return items.slice(); },
  };
}

module.exports = { shellSpec, stripAnsi, isServerCommand, parseServerInfo, parseTerminalInsights, qrSvg, createTerminal, createQueue, killTree };

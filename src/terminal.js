'use strict';
/* Real terminal + dev-server management.
   Windows commands run through cmd.exe (supports &&, unlike
   PowerShell 5.1). Long-running dev servers are kept as managed
   background processes: start returns once the server reports ready,
   stop kills the whole process tree. Emits live events so both the
   sidebar Terminal panel and chat cards stay in sync in real time. */
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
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

const NON_SERVER_RE = /\b(?:(?:npm|yarn|pnpm|bun)\s+(?:--prefix\s+\S+\s+)?(?:install|i|add|remove|uninstall|ci|update|audit|outdated|test|lint|format|typecheck|run\s+(?:build|test|lint|check|typecheck|format))|(?:vite|next|nuxt|astro|webpack|expo)\s+(?:build|export|lint|typecheck|info|doctor|prebuild|install|config|--version|-v|--help|-h)|node\s+(?:--check|-c|-v|--version|-e|--eval)|npx\s+(?:tsc|eslint|prettier|jest|vitest|create-))\b/i;
const SERVER_RE = /\b(?:expo\s+(?:start|go)|metro|(?:npx\s+)?vite(?:\s+(?:dev|preview|serve))?(?:\s|$)|next\s+(?:dev|start)|nuxt\s+dev|webpack(?:-dev-server|\s+serve)|react-scripts\s+start|ng\s+serve|astro\s+dev|remix\s+dev|gatsby\s+develop|http-server|serve\s+-|live-server|nodemon|tsx\s+watch|ts-node-dev|flask\s+run|uvicorn|gunicorn|python3?\s+manage\.py\s+runserver|rails\s+(?:s|server)|php\s+artisan\s+serve|dotnet\s+watch|hugo\s+server|jekyll\s+serve|(?:npm|yarn|pnpm|bun)\s+(?:(?:--prefix|-C)\s+(?:"[^"]+"|'[^']+'|\S+)\s+)?(?:run\s+)?(?:dev|start|serve|preview)(?:\s|$)|node\s+(?:[\w./\\-]+\/)?(?:server|app|index|main)\.(?:m|c)?js(?:\s|$))/i;
function isServerCommand(command) {
  const s = String(command || '').trim();
  if (!s) return false;
  // Never misclassify build/install/check/version commands (e.g. `npx vite build`, `npm install vite`) as dev servers!
  if (NON_SERVER_RE.test(s)) return false;
  return SERVER_RE.test(s);
}

function parseRequestedPort(command) {
  const s = String(command || '');
  const m = s.match(/(?:--port|-p)\s*(?:=|\s)\s*(\d{2,5})\b/i)
    || s.match(/\bPORT\s*=\s*(\d{2,5})\b/i);
  if (!m) return null;
  const p = Number(m[1]);
  return p >= 1 && p <= 65535 ? p : null;
}

const DEFAULT_DEV_PORTS = [3000, 3001, 4000, 5000, 5173, 5174, 5175, 8000, 8080, 8081];
async function scanLocalPorts(ports = DEFAULT_DEV_PORTS) {
  const unique = [...new Set((ports || DEFAULT_DEV_PORTS).map(Number).filter((p) => p >= 1 && p <= 65535))];
  const checks = await Promise.all(unique.map(async (port) => {
    const tcp = await probeTcpPort(port, '127.0.0.1', 280);
    if (!tcp.reachable) return null;
    const url = `http://localhost:${port}/`;
    const httpProbe = await probeServerLive(url, port, 700);
    return {
      port,
      url,
      reachable: true,
      healthy: !!httpProbe.healthy,
      httpStatus: httpProbe.statusCode || null,
    };
  }));
  return checks.filter(Boolean);
}

function probeTcpPort(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const p = Number(port);
    if (!p || p < 1 || p > 65535) return resolve({ reachable: false, error: 'Invalid port' });
    let done = false;
    const finish = (res) => { if (done) return; done = true; try { sock.destroy(); } catch { /* noop */ } resolve(res); };
    const sock = net.createConnection({ host, port: p });
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish({ reachable: true, host, port: p }));
    sock.once('timeout', () => finish({ reachable: false, error: `Timeout connecting to ${host}:${p}` }));
    sock.once('error', (err) => finish({ reachable: false, error: err.code || err.message || 'Connection refused' }));
  });
}

function probeServerLive(url, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    if (url && /^https?:\/\//i.test(String(url))) {
      let parsed;
      try {
        parsed = new URL(String(url));
        if (parsed.hostname === '0.0.0.0' || parsed.hostname === '::' || parsed.hostname === '[::]') {
          parsed.hostname = '127.0.0.1';
        }
      } catch { parsed = null; }
      if (parsed) {
        const client = parsed.protocol === 'https:' ? https : http;
        let done = false;
        const finish = (res) => { if (done) return; done = true; resolve(res); };
        const req = client.get(parsed.href, { timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
          let snippet = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { if (snippet.length < 600) snippet += c; });
          const healthy = res.statusCode >= 200 && res.statusCode < 400;
          const errMsg = healthy ? null : `HTTP ${res.statusCode} ${res.statusMessage || 'Error'}`.trim();
          res.on('end', () => finish({ reachable: true, healthy, statusCode: res.statusCode, error: errMsg, url: parsed.href, snippet: snippet.slice(0, 400) }));
          res.on('error', () => finish({ reachable: true, healthy, statusCode: res.statusCode, error: errMsg, url: parsed.href }));
        });
        req.on('timeout', () => { try { req.destroy(); } catch { /* noop */ } finish({ reachable: false, healthy: false, error: 'HTTP timeout' }); });
        req.on('error', async (err) => {
          // Fallback to 127.0.0.1 if localhost resolved to IPv6 ::1 while server bound IPv4 (or vice versa).
          if (parsed.hostname === 'localhost' && (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND')) {
            const p = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
            const tcp = await probeTcpPort(p, '127.0.0.1', Math.min(timeoutMs, 1000));
            // An open TCP port is NOT HTTP health (could be any
            // process, or a broken page). Reachable only.
            if (tcp.reachable) return finish({ reachable: true, healthy: false, statusCode: null, url: parsed.href, error: 'Port open on 127.0.0.1 but HTTP not verified', note: 'Port open on 127.0.0.1' });
          }
          finish({ reachable: false, healthy: false, error: err.code || err.message || 'Connection refused' });
        });
        return;
      }
    }
    if (port) {
      // TCP connect alone never proves a healthy HTTP server.
      probeTcpPort(port, '127.0.0.1', timeoutMs).then((r) => resolve({
        ...r, healthy: false,
        error: r.reachable ? 'TCP port open but HTTP not verified' : (r.error || 'Connection refused'),
      }));
      return;
    }
    resolve({ reachable: false, healthy: false, error: 'No URL or port detected' });
  });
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
    // Avoid CI=1 for dev servers so Expo prints LAN exp:// URLs and CRA/Vite stay alive;
    // set BROWSER=none so react-scripts/CRA doesn't hang or error trying to open an external browser.
    if (!isServer) env.CI = '1';
    else {
      delete env.CI;
      if (!env.BROWSER) env.BROWSER = 'none';
    }
    return spawn(spec.cmd, spawnArgs, {
      cwd: runCwd, windowsHide: true,
      windowsVerbatimArguments: isWin,
      detached: !isWin,
      stdio: ['pipe', 'pipe', 'pipe'],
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
      verified: !!server.verified,
      httpStatus: server.httpStatus || null,
      running: !server.exited && server.proc && server.proc.exitCode === null,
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
    if (overrideCwd && !setCwd(overrideCwd)) {
      return { ok: false, ready: false, verified: false, output: `Invalid working directory: ${overrideCwd}`, cwd: currentCwd() };
    }
    const applied = applyCd(command);
    const runCwd = currentCwd();
    if (applied.cdError) return { ok: false, ready: false, verified: false, output: applied.cdError, cwd: runCwd };
    let cmd = applied.command || command;
    const requestedPort = parseRequestedPort(cmd);
    // Allow multiple servers in different folders (e.g. backend/ + frontend/), AND allow a second server
    // in the SAME folder if the user explicitly requested a DIFFERENT port (e.g. --port 5174)!
    // Otherwise stop any existing server in the SAME folder first to prevent vite:command-lock & port conflicts.
    const stopped = [];
    const normCwd = path.resolve(runCwd);
    let siblingInSameCwd = false;
    for (const s of [...servers.values()]) {
      if (path.resolve(s.cwd) === normCwd) {
        const existingPort = (s.info && s.info.port) || parseRequestedPort(s.command);
        if (requestedPort && existingPort && requestedPort !== existingPort) {
          siblingInSameCwd = true;
          continue;
        }
        const stopRes = await stopServer(s.id);
        if (stopRes.stopped && stopRes.stopped.length) stopped.push(s.command);
        else {
          return {
            ok: false, ready: false, verified: false, alive: true,
            output: `Previous server in this folder could not be stopped (process still running): ${s.command}. New server was not started.`,
            cwd: runCwd, stoppedPrevious: stopped, failedToStopPrevious: [s.command],
          };
        }
      }
    }
    // When running a second Vite server on a different port in the same folder, pass --bypass-lock so Vite allows it.
    if (siblingInSameCwd && /\bvite\b/i.test(cmd) && !/--bypass-lock/i.test(cmd)) {
      cmd = cmd + ' --bypass-lock';
    }
    const id = 'srv' + (++seq);
    emitEvent({ type: 'start', command, cwd: runCwd, source, isServer: true, serverId: id, running: true });
    const proc = spawnCommand(cmd, runCwd, { isServer: true });
    const server = {
      id, command, cwd: runCwd, proc, output: '', info: {}, startedAt: Date.now(),
      exited: false, exitCode: null, verified: false, httpStatus: null, verifyError: null,
    };
    servers.set(id, server);
    return new Promise((resolve) => {
      let settled = false;
      let verifying = false;
      let lastSig = '';
      let onAbort = null;
      const notifyServerState = (info) => {
        const payload = serverPayload(server, info);
        const sig = `${payload.ready}|${payload.verified}|${payload.httpStatus || ''}|${payload.url || ''}|${payload.expUrl || ''}|${payload.running}`;
        if (sig === lastSig) return;
        lastSig = sig;
        server.info = info;
        emitEvent({ type: 'server', server: payload, source });
        if (onProgress) {
          try { onProgress(payload); } catch { /* ignore */ }
        }
      };
      const settle = (extra = {}) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (server._grace) { clearTimeout(server._grace); server._grace = null; }
        // CRITICAL: Detach chat abort listener once settled so the running background server
        // is NEVER killed when the chat turn ends or a later message interrupts the AI!
        if (signal && onAbort) {
          try { signal.removeEventListener('abort', onAbort); } catch { /* noop */ }
        }
        const info = parseServerInfo(server.output, command);
        server.info = info;
        const alive = !server.exited && proc.exitCode === null;
        const ok = extra.ok !== undefined ? extra.ok : (alive && (!!info.ready || !!server.verified));
        const payload = serverPayload(server, info);
        if (alive && (payload.url || payload.expUrl || payload.verified)) notifyServerState(info);
        resolve({
          ok,
          ready: extra.ready !== undefined ? extra.ready : (alive && (!!info.ready || !!server.verified)),
          verified: !!server.verified,
          httpStatus: server.httpStatus || null,
          verifyError: server.verifyError || null,
          alive,
          id, command, cwd: runCwd, stoppedPrevious: stopped,
          url: payload.url, expUrl: payload.expUrl, networkUrl: payload.networkUrl, port: payload.port,
          qrSvg: payload.qrSvg,
          exitCode: server.exitCode,
          output: server.output.slice(-12000), ...extra,
        });
      };
      // Real post-start stability + live HTTP/TCP verification so Vertex NEVER claims a dead or 404/500 broken server works.
      const verifyAndSettle = async () => {
        if (settled || verifying) return;
        verifying = true;
        try {
          const startVerify = Date.now();
          let probe = { reachable: false, healthy: false, error: null };
          const maxAttempts = 5;
          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            if (settled || server.exited || proc.exitCode !== null) break;
            const info = parseServerInfo(server.output, command);
            if (info.url || info.port) {
              probe = await probeServerLive(info.url, info.port, 1200);
              if (probe.reachable) {
                server.httpStatus = probe.statusCode || null;
                if (probe.healthy) {
                  server.verified = true;
                  server.verifyError = null;
                  break;
                }
                // Server responded with HTTP 4xx/5xx (e.g. 404 Not Found — missing index.html in Vite!)
                server.verified = false;
                server.verifyError = probe.error || `HTTP ${probe.statusCode} error`;
                // Retry once more in case dev bundler is still warming up, otherwise fail honestly.
                if (attempt >= 2) break;
              } else {
                server.verifyError = probe.error || 'Port not listening yet';
              }
            }
            if (attempt < maxAttempts - 1) await new Promise((r) => setTimeout(r, 200));
          }
          // Brief stability hold (at least 350ms total) to catch immediate post-banner crashes (stdin EOF, syntax errors, etc.).
          const elapsed = Date.now() - startVerify;
          if (!settled && !server.exited && proc.exitCode === null && elapsed < 350) {
            await new Promise((r) => setTimeout(r, 350 - elapsed));
          }
          if (settled) return;
          if (server.exited || proc.exitCode !== null) {
            settle({ ok: false, ready: false, exited: true, exitCode: server.exitCode });
            return;
          }
          // If HTTP server responded with 4xx/5xx (e.g. 404), do NOT report ok=true!
          if (server.httpStatus && server.httpStatus >= 400) {
            settle({ ok: false, ready: true, pageBroken: true });
            return;
          }
          settle({ ok: true, ready: true });
        } finally {
          verifying = false;
        }
      };
      if (signal) {
        onAbort = () => { killTree(proc); server.exited = true; servers.delete(id); settle({ ok: false, ready: false, note: 'Stopped by user.' }); };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(async () => {
        if (settled) return;
        const info = parseServerInfo(server.output, command);
        const alive = !server.exited && proc.exitCode === null;
        if (alive && (info.url || info.port)) {
          const probe = await probeServerLive(info.url, info.port, 1500);
          if (probe.reachable) {
            server.httpStatus = probe.statusCode || null;
            server.verified = !!probe.healthy;
            server.verifyError = probe.healthy ? null : (probe.error || 'HTTP not verified');
            if (probe.statusCode && probe.statusCode >= 400) {
              settle({ ok: false, ready: true, pageBroken: true });
              return;
            }
            settle({ ok: !!probe.healthy, ready: true });
            return;
          }
          server.verifyError = probe.error || 'Port did not respond before timeout';
        }
        const actuallyReady = alive && (!!info.ready || !!server.verified);
        settle({
          ok: actuallyReady,
          ready: actuallyReady,
          note: actuallyReady
            ? 'Server process is running in background (check Terminal panel).'
            : 'Server did NOT become ready or open a listening port before timeout. Check the error output below.',
        });
      }, readyTimeoutMs);
      const emit = (d) => {
        const text = stripAnsi(String(d));
        server.output = (server.output + text).slice(-60000);
        if (onOutput) onOutput(text);
        if (onChunk) onChunk(text);
        emitEvent({ type: 'chunk', chunk: text, source, command, serverId: id });
        checkAndEmitInsights(server.output, source, command);
        const info = parseServerInfo(server.output, command);
        if (info.url || info.expUrl) notifyServerState(info);
        // Expo: wait briefly for exp:// URL after Waiting line, or verify+settle once expUrl is present.
        if (info.ready && info.expUrl) verifyAndSettle();
        else if (info.ready && /Waiting on/i.test(server.output)) {
          if (!server._grace) server._grace = setTimeout(() => verifyAndSettle(), 1500);
        } else if (info.ready && !/expo|metro/i.test(command)) {
          if (info.url) verifyAndSettle();
          else if (!server._grace) server._grace = setTimeout(() => verifyAndSettle(), 600);
        }
      };
      proc.stdout.on('data', emit);
      proc.stderr.on('data', emit);
      proc.on('error', (err) => { server.output += String(err.message || err); server.exited = true; settle({ ok: false, ready: false }); });
      proc.on('close', (code) => {
        server.exited = true; server.exitCode = code;
        servers.delete(id);
        const tail = server.output.trim().split(/\r?\n/).slice(-6).join('\n');
        emitEvent({ type: 'serverStopped', serverId: id, command, exitCode: code, tail });
        settle({ ok: false, ready: false, exited: true, exitCode: code });
      });
    });
  }

  /* Wait until a process is ACTUALLY dead (close event / exitCode),
     escalating the kill once. Resolves true only on verified death —
     a timeout alone never counts as "stopped". */
  function waitForDeath(proc, timeoutMs) {
    if (!proc || proc.exitCode !== null || proc.signalCode) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const finish = (dead) => {
        if (done) return; done = true;
        clearTimeout(escalate); clearTimeout(giveUp);
        resolve(dead);
      };
      proc.once('close', () => finish(true));
      proc.once('exit', () => finish(true));
      const escalate = setTimeout(() => {
        if (proc.exitCode === null && !proc.signalCode) {
          // Force-kill the whole tree/group, then keep waiting.
          if (process.platform === 'win32') killTree(proc);
          else {
            try { process.kill(-proc.pid, 'SIGKILL'); }
            catch { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
          }
        }
      }, Math.max(250, Math.floor(timeoutMs / 2)));
      const giveUp = setTimeout(
        () => finish(proc.exitCode !== null || !!proc.signalCode), timeoutMs);
      if (escalate.unref) escalate.unref();
      if (giveUp.unref) giveUp.unref();
    });
  }

  async function stopServer(id, opts = {}) {
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 6000;
    const targets = id ? [servers.get(id)].filter(Boolean) : [...servers.values()];
    if (!targets.length) return { stopped: [], failed: [], ok: true };
    const stopped = [];
    const failed = [];
    await Promise.all(targets.map(async (srv) => {
      if (srv.exited || srv.proc.exitCode !== null || srv.proc.signalCode) {
        servers.delete(srv.id);
        emitEvent({ type: 'serverStopped', serverId: srv.id, command: srv.command });
        stopped.push(srv.command);
        return;
      }
      killTree(srv.proc);
      const dead = await waitForDeath(srv.proc, timeoutMs);
      if (dead) {
        srv.exited = true;
        servers.delete(srv.id);
        emitEvent({ type: 'serverStopped', serverId: srv.id, command: srv.command });
        stopped.push(srv.command);
      } else {
        // Still alive: keep it tracked so listServers/retry see the
        // truth, and report failure instead of claiming stopped.
        failed.push(srv.command);
        emitEvent({ type: 'serverStopFailed', serverId: srv.id, command: srv.command });
      }
    }));
    return { stopped, failed, ok: failed.length === 0 };
  }

  function listServers() {
    return [...servers.values()].map((s) => {
      const info = parseServerInfo(s.output, s.command);
      return serverPayload(s, info);
    });
  }

  async function verifyServers() {
    const out = [];
    for (const s of [...servers.values()]) {
      const info = parseServerInfo(s.output, s.command);
      const alive = !s.exited && s.proc && s.proc.exitCode === null;
      let probe = { reachable: false, error: 'Process exited' };
      if (alive && (info.url || info.port)) {
        probe = await probeServerLive(info.url, info.port, 1800);
        s.verified = !!probe.healthy;
        s.httpStatus = probe.statusCode || null;
        s.verifyError = probe.error || null;
      }
      out.push({
        ...serverPayload(s, info),
        alive,
        reachable: !!probe.reachable,
        healthy: !!probe.healthy,
        httpStatus: probe.statusCode || null,
        verifyError: probe.error || null,
        recentOutput: s.output.trim().split(/\r?\n/).slice(-18).join('\n'),
      });
    }
    return out;
  }

  async function stopActive(opts = {}) {
    if (!activeProc) return false;
    const proc = activeProc;
    const cmd = activeCommand ? activeCommand.command : '';
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 6000;
    killTree(proc);
    const dead = await waitForDeath(proc, timeoutMs);
    if (!dead) return false; // still running — do not claim stopped
    if (activeProc === proc) { activeProc = null; activeCommand = null; }
    emitEvent({ type: 'chunk', chunk: '\n[Vertex: stopped by user]\n', source: 'user' });
    emitEvent({ type: 'end', command: cmd, cwd: currentCwd(), code: -2, source: 'user', running: false });
    return true;
  }

  async function stopAll(opts = {}) {
    const hadActive = !!activeProc;
    const stoppedCmd = await stopActive(opts);
    const res = await stopServer(undefined, opts);
    return {
      stoppedCommand: stoppedCmd,
      failedCommand: hadActive && !stoppedCmd,
      stoppedServers: res.stopped || [],
      failedServers: res.failed || [],
      ok: (!hadActive || stoppedCmd) && (res.failed || []).length === 0,
    };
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
    listServers, verifyServers, scanLocalPorts, currentCwd, setCwd, getLog, getActiveCommand, clearLog,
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

module.exports = {
  shellSpec, stripAnsi, isServerCommand, parseRequestedPort, parseServerInfo, parseTerminalInsights,
  probeServerLive, scanLocalPorts, qrSvg, createTerminal, createQueue, killTree,
};

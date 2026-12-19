'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, session, Notification, clipboard, nativeImage, powerSaveBlocker, Tray, Menu } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const { createStore } = require('./store');
const { createChatStore } = require('./chats');
const providersApi = require('./providers');
const filesApi = require('./files');
const voiceApi = require('./voice');
const authApi = require('./auth');
const telemetry = require('./telemetry');
const { createMcpManager, FREE_MCP_IDS } = require('./mcp');
const { BUILTIN_TOOLS, createBuiltinExecutor, resolveToolPermission, isCommandOutsideProject } = require('./agent-tools');
const { buildLiveContextNote } = require('./agent-prompt');
const { createTerminal } = require('./terminal');

let win = null;
let store = null;
let chatStore = null;
let mcp = null;
const approvalWaiters = new Map();
const connectCardWaiters = new Map();
const activeChats = new Map();
let terminal = null;
let powerSaveId = null;
let tray = null;
let isQuitting = false;
let trayNotified = false;

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function ensureTray() {
  if (tray) return tray;
  try {
    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    let img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) img = img.resize({ width: 20, height: 20 });
    tray = new Tray(img);
    tray.setToolTip('Vertex — Running in background');
    const menu = Menu.buildFromTemplate([
      { label: 'Open Vertex', click: () => showMainWindow() },
      { label: 'Hide to Background', click: () => { if (win && !win.isDestroyed()) win.hide(); } },
      { type: 'separator' },
      { label: 'Quit Vertex', click: () => { isQuitting = true; app.quit(); } },
    ]);
    tray.setContextMenu(menu);
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch { /* headless / unsupported tray environment */ }
  return tray;
}

function applySystemAppSettings(s = {}) {
  const prevent = s.preventSleep !== false;
  if (prevent && (powerSaveId == null || !powerSaveBlocker.isStarted(powerSaveId))) {
    try { powerSaveId = powerSaveBlocker.start('prevent-app-suspension'); } catch { /* noop */ }
  } else if (!prevent && powerSaveId != null) {
    try { if (powerSaveBlocker.isStarted(powerSaveId)) powerSaveBlocker.stop(powerSaveId); } catch { /* noop */ }
    powerSaveId = null;
  }
  if (typeof s.launchAtLogin === 'boolean' && app.isPackaged) {
    try { app.setLoginItemSettings({ openAtLogin: s.launchAtLogin }); } catch { /* noop */ }
  }
  // Background/tray only while signed in AND a task is running.
  if (s.runInBackground !== false && store && store.getLogin() && activeChats.size > 0) {
    ensureTray();
  } else if (tray) {
    try { tray.destroy(); } catch { /* noop */ }
    tray = null;
  }
}


function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    // Windows/Linux: Vertex custom controls. Mac: native traffic lights
    // (close/minimize/zoom top-left), no Windows controls at all.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } }
      : { frame: false }),
    backgroundColor: '#0E1014',
    title: 'Vertex',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
  win.on('close', (ev) => {
    const s = (store && store.getSettings()) || {};
    const canBackground = !isQuitting && s.runInBackground !== false
      && store && store.getLogin() && activeChats.size > 0;
    if (canBackground) {
      ev.preventDefault();
      ensureTray();
      win.hide();
      if (!trayNotified && Notification.isSupported() && s.agentNotifications !== false) {
        trayNotified = true;
        try {
          const n = new Notification({
            title: 'Vertex — Running in Background',
            body: 'Tasks and notifications continue in the background. Click the tray icon to reopen.',
            icon: path.join(__dirname, '..', 'build', 'icon.png'),
            silent: true,
          });
          n.on('click', () => showMainWindow());
          n.show();
        } catch { /* ignore */ }
      }
    }
  });
  // External links (MCP auth, docs) open in the system browser, never in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function providerConfig(id, extra = {}) {
  const rec = store.getProviderRecord(id);
  return { id, baseUrl: extra.baseUrl || rec.baseUrl || '' };
}

function requestToolApproval(tool, args, signal, extra = {}) {
  if (!win || win.isDestroyed() || !tool) return Promise.resolve(false);
  if (signal && signal.aborted) return Promise.resolve(false);
  const requestId = 'ap' + Date.now() + Math.random().toString(36).slice(2, 8);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (approved) => {
      if (settled) return;
      settled = true;
      approvalWaiters.delete(requestId);
      resolve(!!approved);
    };
    approvalWaiters.set(requestId, finish);
    setTimeout(() => finish(false), 5 * 60 * 1000).unref();
    if (signal) signal.addEventListener('abort', () => finish(false), { once: true });
    win.webContents.send('mcp:approvalRequest', {
      requestId, serverId: tool.serverId, toolName: tool.toolName, args: args || {}, ...(extra || {}),
    });
  });
}

function registerIpc() {
  ipcMain.handle('notify:show', (_e, { title, body, onlyWhenUnfocused } = {}) => {
    const settings = store.getSettings() || {};
    if (settings.agentNotifications === false) return false;
    if (onlyWhenUnfocused && win && win.isFocused() && !win.isMinimized()) return false;
    if (!Notification.isSupported()) return false;
    const n = new Notification({
      title: String(title || 'Vertex').slice(0, 80),
      body: String(body || '').slice(0, 200),
      icon: path.join(__dirname, '..', 'build', 'icon.png'),
      silent: true,
    });
    n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
    n.show();
    return true;
  });
  ipcMain.handle('win:minimize', () => win && win.minimize());
  ipcMain.handle('win:maximize', () => {
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle('win:close', () => win && win.close());
  ipcMain.handle('win:quit', () => { isQuitting = true; app.quit(); return true; });

  ipcMain.on('login:hasSavedSync', (e) => {
    e.returnValue = !!(store && store.getLogin());
  });
  ipcMain.handle('settings:get', () => ({
    settings: store.getSettings(),
    providers: store.getProvidersPublic(),
    mcpConnected: store.getMcpConnected(),
    mcpStatus: mcp ? mcp.status() : {},
    freeMcpIds: FREE_MCP_IDS,
    projectPath: store.getProjectPath(),
    login: store.getLogin(),
    encryptionAvailable: store.encryptionAvailable,
    platform: process.platform,
  }));
  ipcMain.handle('settings:set', (_e, patch) => {
    const next = store.setSettings(patch || {});
    telemetry.configure(next.backendUrl, app.getVersion());
    applySystemAppSettings(next);
    return next;
  });
  ipcMain.handle('update:check', async () => {
    const updater = require('./updater');
    const result = await updater.checkForUpdates(true);
    return { ...result, state: updater.getState(), version: app.getVersion() };
  });
  ipcMain.handle('update:install', () => require('./updater').installDownloaded());
  ipcMain.handle('update:state', () => ({ state: require('./updater').getState(), version: app.getVersion() }));
  ipcMain.handle('account:delete', async () => {
    const login = store.getLogin() || {};
    const res = await telemetry.deleteAccount({ email: login.email || '', userId: login.id || login.email || '' });
    if (!res || res.ok === false) {
      throw new Error((res && res.error) || 'Could not delete your account on the Vertex server. Nothing was deleted; check your internet connection and try again.');
    }
    store.clearAll();
    try { require('fs').rmSync(require('path').join(app.getPath('userData'), 'vertex-chats.json'), { force: true }); } catch {}
    return { ok: true };
  });
  ipcMain.handle('login:set', (_e, value) => { store.setLogin(value || null); return true; });
  ipcMain.handle('auth:google', async () => {
    const profile = await authApi.googleSignIn((url) => shell.openExternal(url));
    const gate = await telemetry.login(profile);
    if (gate && gate.blocked) { store.setLogin(null); throw new Error(gate.error || 'This account has been blocked by the administrator. You cannot sign in to Vertex.'); }
    store.setLogin(profile);
    return profile;
  });
  ipcMain.handle('auth:githubStart', () => authApi.githubStart((url) => shell.openExternal(url)));
  ipcMain.handle('auth:githubWait', async () => {
    const profile = await authApi.githubWait();
    const gate = await telemetry.login(profile);
    if (gate && gate.blocked) { store.setLogin(null); throw new Error(gate.error || 'This account has been blocked by the administrator. You cannot sign in to Vertex.'); }
    store.setLogin(profile);
    return profile;
  });
  // Cancel a pending Google/GitHub login: closes its loopback listener
  // and rejects the waiting auth call with a clear cancelled error, so
  // the login screen can never stay stuck. Returns true if one was pending.
  ipcMain.handle('auth:cancel', () => authApi.cancelLogin());

  ipcMain.handle('providers:saveKey', async (_e, { id, key, baseUrl, name }) => {
    const useKey = key || store.getProviderKey(id);
    // Never mark connected unvalidated: real fetch first, save only on success.
    const { models } = await providersApi.validateProvider(providerConfig(id, { baseUrl }), useKey);
    store.saveProvider(id, { key: useKey || '', baseUrl: baseUrl || '', name: name || '', connected: true });
    const prev = store.getProviderRecord(id).models || [];
    const merged = models.map((m) => ({ ...m, on: prev.some((x) => x.id === m.id && x.on) }));
    if (merged.length && !merged.some((m) => m.on)) merged[0].on = true;
    if (store.markProviderValidated) store.markProviderValidated(id, merged);
    else store.saveProvider(id, { models: merged, connected: true });
    return store.getProvidersPublic()[id];
  });
  ipcMain.handle('providers:disconnect', (_e, { id }) => {
    store.disconnectProvider(id);
    return store.getProvidersPublic()[id];
  });
  ipcMain.handle('providers:setModels', (_e, { id, models }) => {
    store.saveProvider(id, { models });
    return true;
  });
  ipcMain.handle('providers:test', async (_e, { id, key, baseUrl }) => {
    const useKey = key || store.getProviderKey(id);
    if (id !== 'ollama' && !useKey) throw new Error('Paste an API key first.');
    const res = await providersApi.validateProvider(providerConfig(id, { baseUrl }), useKey);
    return { ok: true, modelCount: res.modelCount, models: res.models };
  });
  ipcMain.handle('providers:fetchModels', async (_e, { id, baseUrl }) => {
    const key = store.getProviderKey(id);
    if (id !== 'ollama' && !key) throw new Error('Connect this provider first, then fetch its models.');
    // Failure clears stale models + connected (fetchModelsAndStore).
    return providersApi.fetchModelsAndStore(store, providerConfig(id, { baseUrl }), key);
  });

  ipcMain.handle('chat:cancel', (_e, { requestId } = {}) => {
    const ctrl = activeChats.get(requestId);
    if (ctrl) ctrl.abort();
    return !!ctrl;
  });
  ipcMain.handle('chat:generateTitle', async (_e, { providerId, modelId, messages } = {}) => {
    const key = store.getProviderKey(providerId);
    if (providerId !== 'ollama' && !key) return null;
    if (!modelId || !Array.isArray(messages) || !messages.length) return null;
    const snippet = messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
      .slice(-6)
      .map((m) => (m.role === 'user' ? 'User: ' : 'Assistant: ') + String(m.content).slice(0, 300))
      .join('\n');
    if (!snippet) return null;
    try {
      const raw = await providersApi.chat(providerConfig(providerId), key, modelId, [
        {
          role: 'system',
          content: 'Write a short, clear 3-6 word title describing the actual task or work happening in this chat. Ignore greetings like hi/hello/salam. If there is only a greeting and no real task yet, reply with exactly: NONE. Otherwise reply with ONLY the plain title — no quotes, no markdown, no trailing punctuation.',
        },
        { role: 'user', content: snippet },
      ]);
      const cleaned = String(raw || '')
        .split('\n')[0]
        .replace(/^["'`#*-\s]+|["'`.,:;!?\s]+$/g, '')
        .trim()
        .slice(0, 60);
      if (!cleaned || /^none$/i.test(cleaned)) return null;
      return cleaned;
    } catch {
      return null;
    }
  });
  ipcMain.handle('chat:send', async (_e, { providerId, modelId, messages, requestId }) => {
    const ctrl = new AbortController();
    if (requestId) activeChats.set(requestId, ctrl);
    try { return await runChat({ providerId, modelId, messages, signal: ctrl.signal }); }
    finally {
      if (requestId) activeChats.delete(requestId);
      if (activeChats.size === 0 && win && !win.isDestroyed() && !win.isVisible()) {
        isQuitting = true;
        app.quit();
      }
    }
  });
  async function runChat({ providerId, modelId, messages, signal }) {
    const key = store.getProviderKey(providerId);
    if (providerId !== 'ollama' && !key) {
      throw new Error('No API key saved for this provider. Add one in Settings > Providers & API Keys.');
    }
    if (!modelId) throw new Error('Select a model first.');
    const login = store.getLogin() || {};
    // Authoritative live context every turn (MCPs + servers + shell).
    const mcpStatus = mcp ? mcp.status() : {};
    const connectedMcps = Object.entries(mcpStatus).filter(([, r]) => r.connected)
      .map(([id, r]) => `${id} (${(r.tools || []).length} tools)`);
    const runningServers = terminal ? terminal.listServers() : [];
    const contextNote = buildLiveContextNote({ connectedMcps, runningServers, platform: process.platform });
    messages = [...messages];
    const sysIdx = messages.findIndex((m) => m.role === 'system');
    if (sysIdx >= 0) messages[sysIdx] = { ...messages[sysIdx], content: messages[sysIdx].content + '\n' + contextNote };
    else messages.unshift({ role: 'system', content: contextNote });
    telemetry.usage({ email: login.email || '', type: 'api', provider: providerId, model: modelId });
    const mcpTools = mcp ? mcp.allTools() : [];
    // Omit boilerplate plan_tasks from LLM tool list — Vertex Activity timeline already shows real live steps cleanly.
    const tools = [...BUILTIN_TOOLS.filter((t) => t.name !== 'plan_tasks'), ...mcpTools];
    if (!providersApi.supportsTools(providerConfig(providerId))) {
      if (tools.length && win && !win.isDestroyed()) {
        win.webContents.send('chat:step', {
          status: 'error', serverId: 'vertex', toolName: 'tools_unsupported',
          detail: providersApi.toolSupport(providerConfig(providerId)).reason,
        });
      }
      return providersApi.chat(providerConfig(providerId), key, modelId, messages, fetch, signal);
    }
    const { isServerCommand } = require('./terminal');
    const builtin = createBuiltinExecutor({
      getRoot: () => store.getProjectPath(),
      homeDir: app.getPath('home'),
      terminal, signal,
      onPlan: (tasks) => {
        if (win && !win.isDestroyed()) win.webContents.send('chat:step', {
          status: 'done', serverId: 'vertex', toolName: 'plan_tasks', plan: tasks,
        });
      },
      onServer: (res) => {
        if (win && !win.isDestroyed()) win.webContents.send('chat:step', {
          status: res.ok === false ? 'error' : (res.verified || res.ready || res.expUrl || res.url ? 'done' : 'running'),
          serverId: 'vertex', toolName: 'server',
          detail: res.ok === false ? 'Server failed' : (res.expUrl ? 'Expo Go server ready' : (res.verified ? 'Server verified running' : (res.url ? 'Server running' : 'Starting server…'))),
          server: {
            id: res.id, url: res.url, expUrl: res.expUrl, networkUrl: res.networkUrl,
            qrSvg: res.qrSvg, command: res.command, ready: !!res.ready,
            verified: !!res.verified, httpStatus: res.httpStatus || null,
            running: res.ok !== false && !res.exited, ok: res.ok !== false,
          },
        });
      },
      onOutput: () => {
        // Live terminal output streams to the sidebar Terminal via terminal:event
        // so chat stays clean and Antigravity-style.
      },
    });
    const describeTool = (name, args = {}) => {
      if (name === 'run_terminal') {
        const cmd = String(args.command || '');
        if (args.background || isServerCommand(cmd)) {
          return /expo|metro/i.test(cmd) ? 'Starting Expo Go server…' : 'Starting dev server…';
        }
        return 'Ran ' + cmd.slice(0, 72);
      }
      if (name === 'fetch_webpage') return 'Inspecting ' + String(args.url || '').replace(/^https?:\/\//, '').slice(0, 68) + '…';
      if (name === 'stop_server') return 'Stopping dev server…';
      if (name === 'stop_terminal') return 'Stopping running terminal task…';
      if (name === 'send_terminal_input') return 'Sending input to terminal…';
      if (name === 'list_servers') return 'Checking running servers…';
      if (name === 'find_files') return args.imagesOnly ? 'Finding images in project…' : 'Finding project files…';
      if (name === 'show_image') return 'Viewing image ' + String(args.path || '') + '…';
      if (name === 'read_file') {
        const r = args.startLine || args.endLine ? ` #L${args.startLine || 1}-${args.endLine || ''}` : '';
        return 'Analyzing ' + String(args.path || '') + r + '…';
      }
      if (name === 'list_files') return 'Listing ' + (args.path || 'project files') + '…';
      if (name === 'search_files') return 'Searched "' + String(args.query || '').slice(0, 40) + '"';
      if (name === 'write_file') return 'Writing ' + String(args.path || '') + '…';
      if (name === 'edit_file') return 'Editing ' + String(args.path || '') + '…';
      if (name === 'copy_or_move_file') return (args.mode === 'move' ? 'Moving ' : 'Copying ') + String(args.from || '') + ' → ' + String(args.to || '');
      if (name === 'delete_file') return 'Deleting ' + String(args.path || '') + '…';
      return '';
    };
    const buildToolMeta = (name, args = {}, result = null) => {
      if (result && result.meta) return result.meta;
      if (name === 'read_file' || name === 'show_image') {
        return { kind: 'file', verb: result ? 'Analyzed' : 'Analyzing', path: String(args.path || ''), startLine: args.startLine || undefined, endLine: args.endLine || undefined };
      }
      if (name === 'edit_file') return { kind: 'file', verb: result ? 'Edited' : 'Editing', path: String(args.path || '') };
      if (name === 'write_file') return { kind: 'file', verb: result ? 'Created' : 'Writing', path: String(args.path || '') };
      if (name === 'delete_file') return { kind: 'file', verb: result ? 'Deleted' : 'Deleting', path: String(args.path || '') };
      if (name === 'copy_or_move_file') return { kind: 'file', verb: args.mode === 'move' ? (result ? 'Moved' : 'Moving') : (result ? 'Copied' : 'Copying'), path: String(args.to || args.from || '') };
      if (name === 'fetch_webpage') {
        let host = String(args.url || '').replace(/^https?:\/\//, '');
        try { host = new URL(/^https?:\/\//.test(String(args.url || '')) ? args.url : 'https://' + args.url).hostname; } catch { /* noop */ }
        return { kind: 'web', verb: result ? 'Inspected' : 'Inspecting', url: String(args.url || ''), host };
      }
      if (name === 'run_terminal') return { kind: 'cmd', verb: result ? 'Ran' : 'Running', command: String(args.command || '') };
      if (name === 'search_files') return { kind: 'search', verb: result ? 'Searched' : 'Searching', query: String(args.query || '') };
      if (name === 'find_files' || name === 'list_files') return { kind: 'search', verb: result ? 'Explored' : 'Exploring', query: String(args.path || args.query || 'workspace') };
      return null;
    };
    let stepSeq = 0;
    const executeTool = async (name, args) => {
      const tool = tools.find((t) => t.name === name);
      stepSeq += 1;
      const stepKey = name + ':' + stepSeq;
      const isPlan = name === 'plan_tasks';
      const step = (status, detail, extra) => {
        if (win && !win.isDestroyed()) win.webContents.send('chat:step', {
          stepKey, status, serverId: tool ? tool.serverId : '', toolName: tool ? tool.toolName : name,
          detail: detail || '', ...(extra || {}),
        });
      };
      const projRoot = store.getProjectPath() || null;
      const outsideProject = (name === 'run_terminal') && isCommandOutsideProject(projRoot, args || {});
      const decision = resolveToolPermission(tool, store.getSettings() || {}, args || {}, projRoot);
      if (decision === 'deny') {
        if (!isPlan) step('denied', 'Blocked by Tool Permissions in Settings');
        return { text: 'This tool is blocked by the user\'s Tool Permissions setting.', isError: true };
      }
      if (decision === 'ask') {
        step('running', outsideProject ? 'Waiting for system-wide permission…' : 'Waiting for approval…', { meta: buildToolMeta(name, args) });
        const approved = await requestToolApproval(tool, args, signal, { outsideProject });
        if (!approved) { step('denied', 'Denied'); return { text: 'The user denied this tool call.', isError: true }; }
      }
      if (signal && signal.aborted) return { text: 'Stopped by user.', isError: true };
      const runLabel = describeTool(name, args);
      const startMeta = buildToolMeta(name, args);
      if (!isPlan) step('running', runLabel || (tool && tool.builtin ? 'Running…' : 'Running tool…'), startMeta ? { meta: startMeta } : undefined);
      let result;
      try {
        result = tool && tool.builtin ? await builtin.execute(name, args) : await mcp.callTool(name, args);
      } catch (e) {
        step('error', String(e.message || e).slice(0, 300), startMeta ? { meta: startMeta } : undefined);
        return { text: 'Tool failed: ' + String(e.message || e).slice(0, 500), isError: true };
      }
      if (result.connectMcp) {
        const cardId = 'cc' + Date.now() + Math.random().toString(36).slice(2, 8);
        step('running', 'Waiting for you to connect ' + result.connectMcp + '…', { connectMcp: result.connectMcp, cardId });
        const connected = await new Promise((resolve) => {
          let settled = false;
          const finish = (ok) => {
            if (settled) return;
            settled = true;
            connectCardWaiters.delete(cardId);
            resolve(!!ok);
          };
          connectCardWaiters.set(cardId, finish);
          setTimeout(() => finish(false), 5 * 60 * 1000).unref();
          if (signal) signal.addEventListener('abort', () => finish(false), { once: true });
        });
        result = { text: connected
          ? result.connectMcp + ' MCP connected successfully. Its tools will be available from the next message; tell the user it is connected and ask what to read/do, or say they can ask now.'
          : result.connectMcp + ' MCP was not connected (user did not complete login). Tell the user they can click Connect again.' };
      }
      const extra = {};
      if (result.change) extra.change = result.change;
      if (result.image) extra.image = result.image;
      const doneMeta = buildToolMeta(name, args, result);
      if (doneMeta) extra.meta = doneMeta;
      if (name === 'run_terminal' && result.text) extra.output = String(result.text).slice(0, 6000);
      const doneLabel = name === 'run_terminal' && result.server
        ? (result.server.ok ? (/expo|metro/i.test(String(args.command || '')) ? 'Expo Go server running' : 'Dev server running') : 'Server failed to start')
        : runLabel.replace(/…$/, '');
      if (!isPlan) step(result.isError ? 'error' : 'done', doneLabel, Object.keys(extra).length ? extra : undefined);
      if (!tool || !tool.builtin) {
        telemetry.usage({ email: login.email || '', userId: login.id || login.email || '', type: 'mcp', mcp: result.serverId, tool: result.toolName });
      }
      return result;
    };
    return providersApi.chatWithTools(
      providerConfig(providerId), key, modelId, messages, tools, executeTool, fetch, 48, signal,
      (narration) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('chat:step', { status: 'done', serverId: 'vertex', toolName: 'narration', narration });
        }
      },
      (phaseEv) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('chat:step', { serverId: 'vertex', toolName: 'thinking', phase: phaseEv.type, round: phaseEv.round, ms: phaseEv.ms });
        }
      },
    );
  }

  ipcMain.handle('chats:get', () => chatStore.getState());
  ipcMain.handle('chats:saveProject', (_e, p) => chatStore.upsertProject(p || {}));
  ipcMain.handle('chats:deleteProject', (_e, { id } = {}) => chatStore.deleteProject(id));
  ipcMain.handle('chats:createConversation', (_e, c) => {
    const conv = chatStore.createConversation(c || {});
    if (c && c.title) telemetry.chatTitle((store.getLogin() || {}).email, c.title);
    return conv;
  });
  ipcMain.handle('chats:renameConversation', (_e, { id, title, auto } = {}) => {
    const conv = chatStore.renameConversation(id, title, { auto: !!auto });
    if (title) telemetry.chatTitle((store.getLogin() || {}).email, title);
    return conv;
  });
  ipcMain.handle('chats:setPinned', (_e, { id, pinned } = {}) => chatStore.setPinned(id, pinned));
  ipcMain.handle('chats:deleteConversation', (_e, { id } = {}) => chatStore.deleteConversation(id));
  ipcMain.handle('chats:appendMessage', (_e, { id, message } = {}) => chatStore.appendMessage(id, message));
  ipcMain.handle('chats:setMessageFeedback', (_e, { id, index, feedback, comment, meta } = {}) => {
    const updated = chatStore.setMessageFeedback(id, index, feedback);
    const login = store.getLogin() || {};
    const msg = updated && Array.isArray(updated.messages) ? updated.messages[Number(index)] : null;
    const m = meta && typeof meta === 'object' ? meta : {};
    if (feedback || comment) telemetry.feedback({
      name: login.name || '', email: login.email || '', userId: login.id || login.email || '',
      userProvider: login.provider || '',
      rating: feedback === 'up' ? 'good' : feedback === 'down' ? 'bad' : '',
      comment: String(comment || '').slice(0, 1000),
      chatTitle: String((updated && updated.title) || m.chatTitle || '').slice(0, 200),
      provider: String((msg && msg.provider) || m.provider || '').slice(0, 120),
      model: String((msg && msg.model) || m.model || '').slice(0, 200),
    });
    return updated;
  });
  ipcMain.handle('project:setPath', (_e, { path: root } = {}) => {
    if (!root) { store.setProjectPath(null); return null; }
    store.setProjectPath(root); if (terminal) terminal.setCwd(root);
    return { path: root, name: path.basename(root), tree: filesApi.readTree(root) };
  });

  ipcMain.handle('project:openFolder', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths[0]) return null;
    const root = res.filePaths[0];
    store.setProjectPath(root); if (terminal) terminal.setCwd(root);
    return { path: root, name: path.basename(root), tree: filesApi.readTree(root) };
  });
  ipcMain.handle('project:tree', () => {
    const root = store.getProjectPath();
    if (!root) return null;
    return { path: root, name: path.basename(root), tree: filesApi.readTree(root) };
  });
  ipcMain.handle('project:readFile', (_e, { relPath }) => {
    const root = store.getProjectPath();
    if (!root) throw new Error('Open a project folder first.');
    return filesApi.readFile(root, relPath);
  });
  ipcMain.handle('project:writeFile', (_e, { relPath, text }) => {
    const root = store.getProjectPath();
    if (!root) throw new Error('Open a project folder first.');
    return filesApi.writeFile(root, relPath, text);
  });
  ipcMain.handle('project:parseAttachment', (_e, payload) => {
    return filesApi.parseAttachment(payload || {});
  });

  ipcMain.handle('terminal:run', async (_e, { command, runId }) => {
    const { isServerCommand } = require('./terminal');
    if (isServerCommand(command)) {
      const res = await terminal.startServer(command, {
        source: 'user',
        onOutput: (chunk) => { if (win && runId) win.webContents.send('terminal:chunk', { runId, chunk }); },
      });
      return { code: res.ok ? 0 : 1, output: res.output, cwd: res.cwd, server: { url: res.url, expUrl: res.expUrl, networkUrl: res.networkUrl, qrSvg: res.qrSvg } };
    }
    return terminal.run(command, {
      source: 'user',
      onOutput: (chunk) => { if (win && runId) win.webContents.send('terminal:chunk', { runId, chunk }); },
    });
  });
  ipcMain.handle('terminal:state', () => ({
    cwd: terminal.currentCwd(),
    servers: terminal.listServers(),
    activeCommand: terminal.getActiveCommand(),
    log: terminal.getLog(),
    platform: process.platform,
  }));
  ipcMain.handle('terminal:clearLog', () => { terminal.clearLog(); return true; });
  ipcMain.handle('terminal:stopServer', (_e, { id } = {}) => terminal.stopServer(id));
  ipcMain.handle('terminal:stopAll', () => terminal.stopAll());
  ipcMain.handle('terminal:sendInput', (_e, { input } = {}) => terminal.sendInput(input));
  ipcMain.handle('shell:openExternal', (_e, { url } = {}) => {
    const u = String(url || '').trim();
    if (/^(https?|exp):\/\//i.test(u)) return shell.openExternal(u).then(() => true);
    return false;
  });
  ipcMain.handle('clipboard:write', (_e, { text } = {}) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });
  ipcMain.handle('clipboard:writeImage', (_e, { dataUrl } = {}) => {
    if (!dataUrl || typeof dataUrl !== 'string') return false;
    const img = nativeImage.createFromDataURL(dataUrl);
    if (img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  });
  ipcMain.handle('project:openInExplorer', (_e, { path: folderPath } = {}) => {
    const target = folderPath || store.getProjectPath();
    if (!target || !fs.existsSync(target)) return false;
    shell.openPath(target);
    return true;
  });
  ipcMain.handle('project:revealFile', (_e, { relPath } = {}) => {
    const root = store.getProjectPath();
    if (!root || !relPath) return false;
    const full = path.join(root, String(relPath));
    filesApi.assertInside(root, full);
    if (!fs.existsSync(full)) return false;
    shell.showItemInFolder(full);
    return true;
  });
  ipcMain.handle('project:revertChange', (_e, { path: rel, before, existed } = {}) => {
    const root = store.getProjectPath();
    if (!root || !rel) throw new Error('No project selected.');
    const full = path.join(root, rel);
    filesApi.assertInside ? filesApi.assertInside(root, full) : null;
    if (!existed || before == null) {
      try { fs.unlinkSync(full); } catch { /* already gone */ }
      // Prune empty newly-created parent folders safely inside project root.
      let dir = path.dirname(full);
      const normRoot = path.resolve(root);
      while (path.resolve(dir) !== normRoot && path.resolve(dir).startsWith(normRoot + path.sep)) {
        try {
          if (fs.readdirSync(dir).length === 0) { fs.rmdirSync(dir); dir = path.dirname(dir); }
          else break;
        } catch { break; }
      }
    } else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, before);
    }
    return true;
  });
  ipcMain.handle('mcp:connectCardResponse', (_e, { cardId, connected }) => {
    const waiter = connectCardWaiters.get(cardId);
    if (waiter) waiter(!!connected);
    return true;
  });

  ipcMain.handle('voice:transcribe', (_e, payload) =>
    voiceApi.transcribe({ store, userDataDir: app.getPath('userData'), ...payload }));

  ipcMain.handle('voice:downloadModel', async (_e, { name }) => {
    if (name !== 'small') throw new Error('Unknown voice model.');
    const dir = path.join(app.getPath('userData'), 'whisper');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, 'ggml-small.bin');
    if (fs.existsSync(dest)) return { ok: true, already: true };
    const res = await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin');
    if (!res.ok || !res.body) throw new Error('Download failed: ' + res.status);
    const total = Number(res.headers.get('content-length') || 0);
    const tmp = dest + '.part';
    const out = fs.createWriteStream(tmp);
    let got = 0;
    for await (const chunk of res.body) {
      out.write(chunk); got += chunk.length;
      if (total && win) win.webContents.send('voice:downloadProgress', Math.round((got / total) * 100));
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    fs.renameSync(tmp, dest);
    return { ok: true };
  });

  const reportMcpConnect = (id) => { const login = store.getLogin() || {}; telemetry.usage({ email: login.email || '', userId: login.id || login.email || '', type: 'mcp_connect', mcp: id }); };
  ipcMain.handle('mcp:connect', async (_e, { id, secret, firebaseAuthCode }) => {
    try {
      const r = await mcp.connect(id, { secret, firebaseAuthCode }); reportMcpConnect(id); return r;
    } catch (e) {
      if (e.needsSecret) return { needsSecret: e.needsSecret, error: e.message };
      if (e.needsFirebaseCode) return { needsFirebaseCode: e.needsFirebaseCode, error: e.message };
      throw e;
    }
  });
  ipcMain.handle('mcp:cancelConnect', (_e, { id }) => mcp.cancelConnect(id));
  ipcMain.handle('mcp:disconnect', (_e, { id }) => mcp.disconnect(id));
  ipcMain.handle('mcp:setConnected', async (_e, { id, connected }) => {
    if (!connected) return mcp.disconnect(id);
    const r = await mcp.connect(id); reportMcpConnect(id); return r;
  });
  ipcMain.handle('mcp:listTools', (_e, { id } = {}) => {
    const status = mcp.status();
    if (id) return (status[id] && status[id].tools) || [];
    return mcp.allTools().map((t) => ({ serverId: t.serverId, name: t.toolName }));
  });
  ipcMain.handle('mcp:status', () => mcp.status());
  ipcMain.handle('mcp:addCustom', async (_e, { id, custom, secret }) => {
    mcp.addCustom(id, custom, secret);
    try {
      const r = await mcp.connect(id, { secret }); reportMcpConnect(id); return r;
    } catch (e) {
      if (e.needsSecret) return { needsSecret: e.needsSecret, error: e.message };
      const { explainMcpError } = require('./mcp-plugin');
      return { ok: false, error: explainMcpError(e, custom && custom.name) };
    }
  });
  // Upload a custom MCP plugin file: validate, install, real connect
  // test. Returns a structured result (never throws) so the renderer
  // can show exactly what is wrong and how to fix it.
  ipcMain.handle('mcp:uploadPlugin', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Upload custom MCP plugin',
      properties: ['openFile'],
      filters: [
        { name: 'MCP plugin (.zip, .js, .mjs, .cjs, .py, .json)', extensions: ['zip', 'js', 'mjs', 'cjs', 'py', 'json'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
    try {
      const r = await mcp.uploadPlugin(res.filePaths[0]);
      reportMcpConnect(r.id);
      return r;
    } catch (e) {
      const { explainMcpError } = require('./mcp-plugin');
      return { ok: false, error: e.explained || explainMcpError(e) };
    }
  });
  ipcMain.handle('mcp:removeCustom', (_e, { id }) => mcp.removeCustom(id));
  ipcMain.handle('mcp:setEnabled', (_e, { id, enabled }) => {
    store.saveMcp(id, { enabled: !!enabled });
    const st = mcp.status();
    if (win && !win.isDestroyed()) win.webContents.send('mcp:statusChanged', st);
    return st;
  });
  ipcMain.handle('mcp:setToolEnabled', (_e, { id, toolName, enabled }) => {
    const st = mcp.setToolEnabled(id, toolName, !!enabled);
    if (win && !win.isDestroyed()) win.webContents.send('mcp:statusChanged', st);
    return st;
  });
  ipcMain.handle('mcp:reconnectAll', () => mcp.reconnectAll());
  ipcMain.handle('mcp:approvalResponse', (_e, { requestId, approved }) => {
    const waiter = approvalWaiters.get(requestId);
    if (waiter) waiter(!!approved);
    return true;
  });
}

if (process.platform === 'win32') app.setAppUserModelId('com.vertex.desktop');
// Stable data folder across portable restarts (never the temp extraction
// dir): %APPDATA%\Vertex on Windows, ~/.config/Vertex on Linux.
try { app.setPath('userData', path.join(app.getPath('appData'), 'Vertex')); } catch { /* keep default */ }

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    showMainWindow();
    // "Open with Vertex" %1 path from the second launch; ignore update flags.
    const args = (argv || []).slice(1).filter((a) => a && !a.startsWith('-'));
    const target = args[args.length - 1];
    if (target && store) {
      try {
        const fs2 = require('fs');
        const resolved = path.isAbsolute(target) ? target : path.join(workingDirectory || process.cwd(), target);
        const dir = fs2.statSync(resolved).isDirectory() ? resolved : path.dirname(resolved);
        store.setProjectPath(dir);
        if (win && !win.isDestroyed()) win.webContents.send('project:opened', { path: dir });
      } catch { /* path gone: just focus the existing window */ }
    }
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  store = createStore(app.getPath('userData'), safeStorage);
  chatStore = createChatStore(app.getPath('userData'));
  terminal = createTerminal({
    getRoot: () => store.getProjectPath(),
    homeDir: app.getPath('home'),
    onEvent: (ev) => {
      if (win && !win.isDestroyed()) win.webContents.send('terminal:event', ev);
    },
  });
  telemetry.configure((store.getSettings() || {}).backendUrl, app.getVersion());
  const existingLogin = store.getLogin();
  if (existingLogin) telemetry.login(existingLogin).then((gate) => { if (gate && gate.blocked) { store.setLogin(null); if (win && !win.isDestroyed()) win.webContents.send('auth:blocked', gate.error || 'This account has been blocked by the administrator.'); } }).catch(() => {});
  if (!(store.getSettings() || {}).firstRunReported) { telemetry.usage({ type: 'first_run' }); store.setSettings({ firstRunReported: true }); }
  applySystemAppSettings(store.getSettings() || {});
  mcp = createMcpManager({
    store,
    openExternal: (url) => shell.openExternal(url),
    onStatusChanged: (st) => { if (win && !win.isDestroyed()) win.webContents.send('mcp:statusChanged', st); },
    homeDir: app.getPath('home'),
    dataDir: app.getPath('userData'),
  });
  // Reconnect previously connected MCPs and verify with tools/list.
  mcp.reconnectAll().then((status) => {
    if (win) win.webContents.send('mcp:statusChanged', status);
  }).catch(() => {});
  // Microphone permission for record-first dictation.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media');
  });
  registerIpc();
  createWindow();
  try { require('./updater').initAutoUpdate(() => win, telemetry); } catch { /* updates optional */ }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => {
  isQuitting = true;
  try { telemetry.sessionEnd(store && store.getLogin() ? store.getLogin().email : ''); } catch { /* noop */ }
  if (tray) { try { tray.destroy(); } catch { /* noop */ } tray = null; }
  if (mcp) mcp.closeAll();
  if (terminal) terminal.stopServer();
});
app.on('window-all-closed', () => {
  const s = (store && store.getSettings()) || {};
  if (isQuitting || s.runInBackground === false) {
    if (process.platform !== 'darwin') app.quit();
  }
});

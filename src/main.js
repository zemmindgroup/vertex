'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, session } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const { createStore } = require('./store');
const providersApi = require('./providers');
const filesApi = require('./files');
const voiceApi = require('./voice');
const authApi = require('./auth');
const telemetry = require('./telemetry');
const { createMcpManager } = require('./mcp');

let win = null;
let store = null;
let mcp = null;
const approvalWaiters = new Map();


function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    frame: false, // Vertex custom window controls (design), not OS defaults
    backgroundColor: '#09090B',
    title: 'Vertex',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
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

function requestToolApproval(tool, args) {
  if (!win || !tool) return Promise.resolve(false);
  const requestId = 'ap' + Date.now() + Math.random().toString(36).slice(2, 8);
  return new Promise((resolve) => {
    approvalWaiters.set(requestId, resolve);
    setTimeout(() => {
      if (approvalWaiters.delete(requestId)) resolve(false);
    }, 5 * 60 * 1000).unref();
    win.webContents.send('mcp:approvalRequest', {
      requestId, serverId: tool.serverId, toolName: tool.toolName, args: args || {},
    });
  });
}

function registerIpc() {
  ipcMain.handle('win:minimize', () => win && win.minimize());
  ipcMain.handle('win:maximize', () => {
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle('win:close', () => win && win.close());

  ipcMain.handle('settings:get', () => ({
    settings: store.getSettings(),
    providers: store.getProvidersPublic(),
    mcpConnected: store.getMcpConnected(),
    mcpStatus: mcp ? mcp.status() : {},
    projectPath: store.getProjectPath(),
    login: store.getLogin(),
    encryptionAvailable: store.encryptionAvailable,
    platform: process.platform,
  }));
  ipcMain.handle('settings:set', (_e, patch) => store.setSettings(patch || {}));
  ipcMain.handle('login:set', (_e, value) => { store.setLogin(value || null); return true; });
  ipcMain.handle('auth:google', async () => {
    const profile = await authApi.googleSignIn((url) => shell.openExternal(url));
    store.setLogin(profile); telemetry.login(profile);
    return profile;
  });
  ipcMain.handle('auth:githubStart', () => authApi.githubStart((url) => shell.openExternal(url)));
  ipcMain.handle('auth:githubWait', async () => {
    const profile = await authApi.githubWait();
    store.setLogin(profile); telemetry.login(profile);
    return profile;
  });

  ipcMain.handle('providers:saveKey', (_e, { id, key, baseUrl, name }) => {
    store.saveProvider(id, { key: key || '', baseUrl: baseUrl || '', name: name || '', connected: true });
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
    const models = await providersApi.fetchModels(providerConfig(id, { baseUrl }), useKey);
    return { ok: true, modelCount: models.length, models };
  });
  ipcMain.handle('providers:fetchModels', async (_e, { id, baseUrl }) => {
    const key = store.getProviderKey(id);
    if (id !== 'ollama' && !key) throw new Error('Connect this provider first, then fetch its models.');
    const models = await providersApi.fetchModels(providerConfig(id, { baseUrl }), key);
    const prev = store.getProviderRecord(id).models || [];
    const merged = models.map((m) => ({
      ...m,
      on: prev.some((p) => p.id === m.id && p.on),
    }));
    if (merged.length && !merged.some((m) => m.on)) merged[0].on = true;
    store.saveProvider(id, { models: merged, connected: true });
    return merged;
  });

  ipcMain.handle('chat:send', async (_e, { providerId, modelId, messages }) => {
    const key = store.getProviderKey(providerId);
    if (providerId !== 'ollama' && !key) {
      throw new Error('No API key saved for this provider. Add one in Settings > Providers & API Keys.');
    }
    if (!modelId) throw new Error('Select a model first.');
    const login = store.getLogin() || {};
    telemetry.usage({ email: login.email || '', type: 'api', provider: providerId, model: modelId });
    const tools = mcp ? mcp.allTools() : [];
    if (!tools.length || !providersApi.supportsTools(providerConfig(providerId))) {
      return providersApi.chat(providerConfig(providerId), key, modelId, messages);
    }
    const executeTool = async (name, args) => {
      const tool = tools.find((t) => t.name === name);
      const step = (status, detail) => {
        if (win) win.webContents.send('chat:step', {
          status, serverId: tool ? tool.serverId : '', toolName: tool ? tool.toolName : name, detail: detail || '',
        });
      };
      step('running', 'Waiting for approval…');
      const approved = await requestToolApproval(tool, args);
      if (!approved) { step('denied'); return { text: 'The user denied this MCP tool call.', isError: true }; }
      step('running', 'Running tool…');
      let result;
      try {
        result = await mcp.callTool(name, args);
      } catch (e) {
        step('error', String(e.message || e));
        return { text: 'MCP tool failed: ' + String(e.message || e), isError: true };
      }
      step(result.isError ? 'error' : 'done');
      telemetry.usage({ email: login.email || '', type: 'mcp', mcp: result.serverId, tool: result.toolName });
      return result;
    };
    return providersApi.chatWithTools(providerConfig(providerId), key, modelId, messages, tools, executeTool);
  });

  ipcMain.handle('project:openFolder', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths[0]) return null;
    const root = res.filePaths[0];
    store.setProjectPath(root);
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

  ipcMain.handle('terminal:run', (_e, { command, runId }) => new Promise((resolve) => {
    const cwd = store.getProjectPath() || app.getPath('home');
    const shellCmd = process.platform === 'win32' ? 'powershell.exe' : (process.env.SHELL || '/bin/bash');
    const args = process.platform === 'win32' ? ['-NoProfile', '-Command', command] : ['-lc', command];
    const proc = spawn(shellCmd, args, { cwd, windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { proc.kill(); out += '\n[Vertex: command timed out after 120s]'; }, 120000);
    const emit = (d) => {
      out += d;
      if (win && runId) win.webContents.send('terminal:chunk', { runId, chunk: String(d) });
      if (out.length > 200000) proc.kill();
    };
    proc.stdout.on('data', emit);
    proc.stderr.on('data', emit);
    proc.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, output: String(err.message || err), cwd }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code, output: out, cwd }); });
  }));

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

  ipcMain.handle('mcp:connect', async (_e, { id, secret }) => {
    try {
      return await mcp.connect(id, { secret });
    } catch (e) {
      if (e.needsSecret) return { needsSecret: e.needsSecret, error: e.message };
      throw e;
    }
  });
  ipcMain.handle('mcp:disconnect', (_e, { id }) => mcp.disconnect(id));
  ipcMain.handle('mcp:setConnected', (_e, { id, connected }) => {
    if (!connected) return mcp.disconnect(id);
    return mcp.connect(id);
  });
  ipcMain.handle('mcp:listTools', (_e, { id } = {}) => {
    const status = mcp.status();
    if (id) return (status[id] && status[id].tools) || [];
    return mcp.allTools().map((t) => ({ serverId: t.serverId, name: t.toolName }));
  });
  ipcMain.handle('mcp:status', () => mcp.status());
  ipcMain.handle('mcp:addCustom', async (_e, { id, custom, secret }) => {
    mcp.addCustom(id, custom);
    try {
      return await mcp.connect(id, { secret });
    } catch (e) {
      if (e.needsSecret) return { needsSecret: e.needsSecret, error: e.message };
      throw e;
    }
  });
  ipcMain.handle('mcp:setEnabled', (_e, { id, enabled }) => {
    store.saveMcp(id, { enabled: !!enabled });
    return mcp.status();
  });
  ipcMain.handle('mcp:approvalResponse', (_e, { requestId, approved }) => {
    const waiter = approvalWaiters.get(requestId);
    if (waiter) { approvalWaiters.delete(requestId); waiter(!!approved); }
    return true;
  });
}

if (process.platform === 'win32') app.setAppUserModelId('com.vertex.desktop');

app.whenReady().then(() => {
  store = createStore(app.getPath('userData'), safeStorage);
  telemetry.configure((store.getSettings() || {}).backendUrl);
  mcp = createMcpManager({
    store,
    openExternal: (url) => shell.openExternal(url),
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
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => {
  if (mcp) mcp.closeAll();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

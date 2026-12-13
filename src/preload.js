'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/* The only bridge between the design renderer and the desktop backend.
   Raw API keys never come back to the renderer. */
contextBridge.exposeInMainWorld('vertex', {
  isDesktop: true,
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    onMaximized: (fn) => ipcRenderer.on('win:maximized', (_e, v) => fn(v)),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    setLogin: (value) => ipcRenderer.invoke('login:set', value),
  },
  auth: {
    google: () => ipcRenderer.invoke('auth:google'),
    githubStart: () => ipcRenderer.invoke('auth:githubStart'),
    githubWait: () => ipcRenderer.invoke('auth:githubWait'),
  },
  providers: {
    saveKey: (id, key, opts) => ipcRenderer.invoke('providers:saveKey', { id, key, ...(opts || {}) }),
    disconnect: (id) => ipcRenderer.invoke('providers:disconnect', { id }),
    setModels: (id, models) => ipcRenderer.invoke('providers:setModels', { id, models }),
    test: (id, key, baseUrl) => ipcRenderer.invoke('providers:test', { id, key, baseUrl }),
    fetchModels: (id, baseUrl) => ipcRenderer.invoke('providers:fetchModels', { id, baseUrl }),
  },
  chat: {
    send: (providerId, modelId, messages) =>
      ipcRenderer.invoke('chat:send', { providerId, modelId, messages }),
    onStep: (fn) => ipcRenderer.on('chat:step', (_e, step) => fn(step)),
  },
  project: {
    openFolder: () => ipcRenderer.invoke('project:openFolder'),
    tree: () => ipcRenderer.invoke('project:tree'),
    readFile: (relPath) => ipcRenderer.invoke('project:readFile', { relPath }),
  },
  terminal: {
    run: (command, runId) => ipcRenderer.invoke('terminal:run', { command, runId }),
    onChunk: (fn) => ipcRenderer.on('terminal:chunk', (_e, data) => fn(data)),
  },
  voice: {
    transcribe: (audioBase64, mimeType, language) =>
      ipcRenderer.invoke('voice:transcribe', { audioBase64, mimeType, language }),
    downloadModel: (name) => ipcRenderer.invoke('voice:downloadModel', { name }),
    onDownloadProgress: (fn) => ipcRenderer.on('voice:downloadProgress', (_e, pct) => fn(pct)),
  },
  mcp: {
    connect: (id, secret) => ipcRenderer.invoke('mcp:connect', { id, secret }),
    disconnect: (id) => ipcRenderer.invoke('mcp:disconnect', { id }),
    setConnected: (id, connected) => ipcRenderer.invoke('mcp:setConnected', { id, connected }),
    listTools: (id) => ipcRenderer.invoke('mcp:listTools', { id }),
    status: () => ipcRenderer.invoke('mcp:status'),
    addCustom: (id, custom, secret) => ipcRenderer.invoke('mcp:addCustom', { id, custom, secret }),
    setEnabled: (id, enabled) => ipcRenderer.invoke('mcp:setEnabled', { id, enabled }),
    approvalResponse: (requestId, approved) =>
      ipcRenderer.invoke('mcp:approvalResponse', { requestId, approved }),
    onApprovalRequest: (fn) => ipcRenderer.on('mcp:approvalRequest', (_e, req) => fn(req)),
    onStatusChanged: (fn) => ipcRenderer.on('mcp:statusChanged', (_e, status) => fn(status)),
  },
});

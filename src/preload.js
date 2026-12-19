'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/* The only bridge between the design renderer and the desktop backend.
   Raw API keys never come back to the renderer. */
contextBridge.exposeInMainWorld('vertex', {
  isDesktop: true,
  platform: process.platform,
  notify: (title, body, onlyWhenUnfocused) =>
    ipcRenderer.invoke('notify:show', { title, body, onlyWhenUnfocused }),
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    quit: () => ipcRenderer.invoke('win:quit'),
    onMaximized: (fn) => ipcRenderer.on('win:maximized', (_e, v) => fn(v)),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    setLogin: (value) => ipcRenderer.invoke('login:set', value),
  },
  account: { delete: () => ipcRenderer.invoke('account:delete') },
  auth: {
    hasSavedSync: () => ipcRenderer.sendSync('login:hasSavedSync'),
    google: () => ipcRenderer.invoke('auth:google'),
    githubStart: () => ipcRenderer.invoke('auth:githubStart'),
    githubWait: () => ipcRenderer.invoke('auth:githubWait'),
    cancel: () => ipcRenderer.invoke('auth:cancel'),
    onBlocked: (fn) => ipcRenderer.on('auth:blocked', (_e, msg) => fn(msg)),
  },
  providers: {
    saveKey: (id, key, opts) => ipcRenderer.invoke('providers:saveKey', { id, key, ...(opts || {}) }),
    disconnect: (id) => ipcRenderer.invoke('providers:disconnect', { id }),
    setModels: (id, models) => ipcRenderer.invoke('providers:setModels', { id, models }),
    test: (id, key, baseUrl) => ipcRenderer.invoke('providers:test', { id, key, baseUrl }),
    fetchModels: (id, baseUrl) => ipcRenderer.invoke('providers:fetchModels', { id, baseUrl }),
  },
  chat: {
    send: (providerId, modelId, messages, requestId) =>
      ipcRenderer.invoke('chat:send', { providerId, modelId, messages, requestId }),
    cancel: (requestId) => ipcRenderer.invoke('chat:cancel', { requestId }),
    generateTitle: (providerId, modelId, messages) =>
      ipcRenderer.invoke('chat:generateTitle', { providerId, modelId, messages }),
    onStep: (fn) => ipcRenderer.on('chat:step', (_e, step) => fn(step)),
  },
  chats: {
    get: () => ipcRenderer.invoke('chats:get'),
    saveProject: (p) => ipcRenderer.invoke('chats:saveProject', p),
    deleteProject: (id) => ipcRenderer.invoke('chats:deleteProject', { id }),
    createConversation: (c) => ipcRenderer.invoke('chats:createConversation', c),
    renameConversation: (id, title, opts) =>
      ipcRenderer.invoke('chats:renameConversation', { id, title, ...(opts || {}) }),
    setPinned: (id, pinned) => ipcRenderer.invoke('chats:setPinned', { id, pinned }),
    deleteConversation: (id) => ipcRenderer.invoke('chats:deleteConversation', { id }),
    appendMessage: (id, message) => ipcRenderer.invoke('chats:appendMessage', { id, message }),
    setMessageFeedback: (id, index, feedback, comment, meta) =>
      ipcRenderer.invoke('chats:setMessageFeedback', { id, index, feedback, comment, meta }),
  },
  project: {
    setPath: (path) => ipcRenderer.invoke('project:setPath', { path }),
    openFolder: () => ipcRenderer.invoke('project:openFolder'),
    tree: () => ipcRenderer.invoke('project:tree'),
    readFile: (relPath) => ipcRenderer.invoke('project:readFile', { relPath }),
    writeFile: (relPath, text) => ipcRenderer.invoke('project:writeFile', { relPath, text }),
    parseAttachment: (payload) => ipcRenderer.invoke('project:parseAttachment', payload),
    revealFile: (relPath) => ipcRenderer.invoke('project:revealFile', { relPath }),
    openInExplorer: (path) => ipcRenderer.invoke('project:openInExplorer', { path }),
    revertChange: (change) => ipcRenderer.invoke('project:revertChange', change),
  },
  updates: {
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    state: () => ipcRenderer.invoke('update:state'),
    onEvent: (fn) => ipcRenderer.on('update:event', (_e, st) => fn(st)),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', { url }),
  },
  clipboard: {
    write: (text) => ipcRenderer.invoke('clipboard:write', { text }),
    writeImage: (dataUrl) => ipcRenderer.invoke('clipboard:writeImage', { dataUrl }),
  },
  terminal: {
    run: (command, runId) => ipcRenderer.invoke('terminal:run', { command, runId }),
    state: () => ipcRenderer.invoke('terminal:state'),
    clearLog: () => ipcRenderer.invoke('terminal:clearLog'),
    stopServer: (id) => ipcRenderer.invoke('terminal:stopServer', { id }),
    stopAll: () => ipcRenderer.invoke('terminal:stopAll'),
    sendInput: (input) => ipcRenderer.invoke('terminal:sendInput', { input }),
    onChunk: (fn) => ipcRenderer.on('terminal:chunk', (_e, data) => fn(data)),
    onEvent: (fn) => ipcRenderer.on('terminal:event', (_e, ev) => fn(ev)),
  },
  voice: {
    transcribe: (audioBase64, mimeType, language) =>
      ipcRenderer.invoke('voice:transcribe', { audioBase64, mimeType, language }),
    downloadModel: (name) => ipcRenderer.invoke('voice:downloadModel', { name }),
    onDownloadProgress: (fn) => ipcRenderer.on('voice:downloadProgress', (_e, pct) => fn(pct)),
  },
  mcp: {
    connect: (id, secret, firebaseAuthCode) => ipcRenderer.invoke('mcp:connect', { id, secret, firebaseAuthCode }),
    cancelConnect: (id) => ipcRenderer.invoke('mcp:cancelConnect', { id }),
    disconnect: (id) => ipcRenderer.invoke('mcp:disconnect', { id }),
    setConnected: (id, connected) => ipcRenderer.invoke('mcp:setConnected', { id, connected }),
    listTools: (id) => ipcRenderer.invoke('mcp:listTools', { id }),
    status: () => ipcRenderer.invoke('mcp:status'),
    addCustom: (id, custom, secret) => ipcRenderer.invoke('mcp:addCustom', { id, custom, secret }),
    uploadPlugin: () => ipcRenderer.invoke('mcp:uploadPlugin'),
    removeCustom: (id) => ipcRenderer.invoke('mcp:removeCustom', { id }),
    setEnabled: (id, enabled) => ipcRenderer.invoke('mcp:setEnabled', { id, enabled }),
    setToolEnabled: (id, toolName, enabled) => ipcRenderer.invoke('mcp:setToolEnabled', { id, toolName, enabled }),
    reconnectAll: () => ipcRenderer.invoke('mcp:reconnectAll'),
    connectCardResponse: (cardId, connected) =>
      ipcRenderer.invoke('mcp:connectCardResponse', { cardId, connected }),
    approvalResponse: (requestId, approved) =>
      ipcRenderer.invoke('mcp:approvalResponse', { requestId, approved }),
    onApprovalRequest: (fn) => ipcRenderer.on('mcp:approvalRequest', (_e, req) => fn(req)),
    onStatusChanged: (fn) => ipcRenderer.on('mcp:statusChanged', (_e, status) => fn(status)),
  },
});

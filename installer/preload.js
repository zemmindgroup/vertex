const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('setup', {
  defaults: (dest) => ipcRenderer.invoke('setup:defaults', dest),
  browse: (current) => ipcRenderer.invoke('setup:browse', current),
  install: (opts) => ipcRenderer.invoke('setup:install', opts),
  onProgress: (fn) => ipcRenderer.on('setup:progress', (_e, d) => fn(d)),
  minimize: () => ipcRenderer.send('setup:minimize'),
  close: () => ipcRenderer.send('setup:close'),
  finish: (launch, dest) => ipcRenderer.send('setup:finish', launch, dest),
});

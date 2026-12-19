'use strict';
/* Settings persistence: userData/vertex-settings.json.
   Provider keys are encrypted with Electron safeStorage (OS keychain)
   when available; otherwise stored base64 with a visible warning flag. */
const fs = require('fs');
const path = require('path');

function createStore(userDataDir, safeStorage) {
  const file = path.join(userDataDir, 'vertex-settings.json');
  let data = { settings: {}, providers: {}, mcpConnected: {}, mcp: {}, projectPath: null, login: null };
  try {
    if (fs.existsSync(file)) data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch { /* corrupt file -> start fresh, never crash the app */ }

  const encryptionAvailable = !!(safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable());

  function save() {
    fs.mkdirSync(userDataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }
  function encryptKey(plain) {
    if (!plain) return '';
    if (encryptionAvailable) return 'enc:' + safeStorage.encryptString(plain).toString('base64');
    return 'plain:' + Buffer.from(plain, 'utf8').toString('base64');
  }
  function decryptKey(stored) {
    if (!stored) return '';
    try {
      if (stored.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
      if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString('utf8');
    } catch { return ''; }
    return '';
  }

  return {
    encryptionAvailable,
    clearAll(){ data={settings:{},providers:{},mcpConnected:{},mcp:{},projectPath:null,login:null}; save(); },
    getSettings: () => data.settings,
    setSettings(patch) { data.settings = { ...data.settings, ...patch }; save(); return data.settings; },
    getProjectPath: () => data.projectPath,
    setProjectPath(p) { data.projectPath = p; save(); },
    getLogin: () => data.login,
    setLogin(v) { data.login = v; save(); },
    /* Provider records never expose the raw key back to the renderer;
       only whether one is saved, its enabled models and connection state. */
    getProvidersPublic() {
      const out = {};
      for (const [id, rec] of Object.entries(data.providers)) {
        const models = Array.isArray(rec.models) ? rec.models : [];
        out[id] = {
          // Zero fetched models can never be "connected", whatever a
          // stale record claims.
          connected: !!rec.connected && models.length > 0,
          validated: !!rec.validatedAt && models.length > 0,
          validatedAt: rec.validatedAt || null,
          lastError: rec.lastError || '',
          hasKey: !!rec.keyEnc,
          models,
          baseUrl: rec.baseUrl || '',
          name: rec.name || '',
        };
      }
      return out;
    },
    getProviderKey(id) { return decryptKey(data.providers[id]?.keyEnc || ''); },
    getProviderRecord(id) { return data.providers[id] || {}; },
    saveProvider(id, patch) {
      const rec = { ...(data.providers[id] || {}), ...patch };
      if (patch.key !== undefined) { rec.keyEnc = encryptKey(patch.key); delete rec.key; }
      // Invariant: no models => not connected (zero models != ok).
      if (!Array.isArray(rec.models) || !rec.models.length) rec.connected = false;
      data.providers[id] = rec;
      save();
      return rec;
    },
    /* Only call after providers.validateProvider/fetchModels really
       succeeded — this is the one path that marks a provider
       validated+connected with its real fetched models. */
    markProviderValidated(id, models, extra = {}) {
      const list = Array.isArray(models) ? models.filter((m) => m && m.id) : [];
      if (!list.length) {
        return this.markProviderFetchFailed(id, new Error('The provider returned no usable models.'));
      }
      const rec = {
        ...(data.providers[id] || {}), ...extra,
        models: list, connected: true, validatedAt: Date.now(), lastError: '',
      };
      if (extra.key !== undefined) { rec.keyEnc = encryptKey(extra.key); delete rec.key; }
      data.providers[id] = rec;
      save();
      return rec;
    },
    /* Failed model fetch: stale models must not survive. */
    markProviderFetchFailed(id, error) {
      const rec = {
        ...(data.providers[id] || {}),
        models: [], connected: false, validatedAt: null,
        lastError: String((error && error.message) || error || 'Model fetch failed.'),
      };
      data.providers[id] = rec;
      save();
      return rec;
    },
    disconnectProvider(id) {
      data.providers[id] = { ...(data.providers[id] || {}), connected: false, keyEnc: '', models: [] };
      save();
    },
    getMcpConnected: () => data.mcpConnected,
    setMcpConnected(id, value) {
      if (value) data.mcpConnected[id] = true; else delete data.mcpConnected[id];
      save();
      return data.mcpConnected;
    },
    /* MCP records: connection state + tool names are public; secrets
       (OAuth tokens, connection strings, API keys) are encrypted with
       the same OS-keychain scheme as provider keys and never returned
       to the renderer. */
    getMcpRecord(id) { return (data.mcp || {})[id] || {}; },
    getMcpRecords() { return data.mcp || {}; },
    saveMcp(id, patch) {
      data.mcp = data.mcp || {};
      const rec = { ...(data.mcp[id] || {}), ...patch };
      if (rec.custom) rec.custom = { ...rec.custom, version: rec.custom.version || '' };
      if (!Array.isArray(rec.disabledTools)) rec.disabledTools = [];
      if (patch.secret !== undefined) {
        rec.secretEnc = patch.secret ? encryptKey(JSON.stringify(patch.secret)) : '';
        delete rec.secret;
      }
      data.mcp[id] = rec;
      if (rec.connected) data.mcpConnected[id] = true; else delete data.mcpConnected[id];
      save();
      return rec;
    },
    deleteMcp(id) {
      if (data.mcp) delete data.mcp[id];
      delete data.mcpConnected[id];
      save();
    },
    getMcpSecret(id) {
      const enc = (data.mcp || {})[id]?.secretEnc || '';
      if (!enc) return null;
      try { return JSON.parse(decryptKey(enc)); } catch { return null; }
    },
    getMcpPublic() {
      const out = {};
      for (const [id, rec] of Object.entries(data.mcp || {})) {
        const savedTools = Array.isArray(rec.tools) ? rec.tools : [];
        out[id] = {
          // The store only knows what was saved, not what is live.
          // Live/AI-usable state comes from mcp.status() only.
          connected: false,
          live: false,
          aiUsable: false,
          savedConnected: !!rec.connected,
          enabled: rec.enabled !== false,
          tools: [],
          savedTools,
          toolCount: 0,
          savedToolCount: savedTools.length,
          disabledTools: Array.isArray(rec.disabledTools) ? [...rec.disabledTools] : [],
          hasSecret: !!rec.secretEnc,
          // Never invent a custom version.
          custom: rec.custom ? { ...rec.custom, version: rec.custom.version || '' } : null,
          lastError: rec.lastError || '',
        };
      }
      return out;
    },
  };
}

module.exports = { createStore };

'use strict';
/* Vertex desktop adapter: wires the approved design UI to the real
   Electron backend (window.vertex). Loaded after the design script.
   In a plain browser (no window.vertex) everything stays as designed. */
(function () {
  if (!window.vertex || !window.__vertexDesign) return;
  const V = window.vertex;
  const D = window.__vertexDesign;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  let project = null; // {path,name,tree}
  let chatHistory = [];
  let allowCommandsInChat = false;

  const esc = D.esc;
  D.setComposerText = function (t) {
    const input = document.querySelector('#composerInput');
    if (!input) return;
    input.innerText = t;
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  function errText(e) { return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }

  /* ---------- settings + providers persistence ---------- */
  // Empty first run, immediately: no seeded model/conversations/projects.
  for (const p of D.providers) { p.connected = false; p.key = ''; p.models = []; }
  D.projects.length = 0;
  if (D.conversations) D.conversations.length = 0;
  D.state.project = null; D.state.model = null;
  // No fake MCP state: design presets (GitHub/Filesystem/Memory "connected")
  // are cleared; only servers verified by tools/list show as connected.
  for (const e of D.extensions) {
    if (e.mcp) { e.connected = false; e.installed = false; e.enabled = false; }
  }
  D.renderSidebar(); D.renderCompTop(); D.refreshModelLabel(); D.goHome();

  async function loadState() {
    try {
      const saved = await V.settings.get();
      const s = saved.settings || {};
      for (const k of ['themeMode', 'font', 'fontSize', 'accentDark', 'accentLight', 'contrast', 'voiceLangCode', 'model', 'preset', 'sendKey', 'queue']) {
        if (s[k] !== undefined) D.state[k] = s[k];
      }
      if (s.dark) D.state.dark = { ...D.state.dark, ...s.dark };
      if (s.light) D.state.light = { ...D.state.light, ...s.light };
      // Real providers only: the design's demo Gemini key is not real.
      for (const p of D.providers) {
        const rec = (saved.providers || {})[p.id];
        p.key = rec && rec.hasKey ? '••••••••••••' : '';
        p.connected = !!(rec && rec.connected && (rec.hasKey || p.local));
        if (rec && rec.models && rec.models.length) p.models = rec.models;
        else p.models = [];
        if (rec && rec.baseUrl) p.endpoint = rec.baseUrl.replace(/^https?:\/\//, '');
      }
      for (const [id, rec] of Object.entries(saved.providers || {})) {
        if (!D.providers.some((p) => p.id === id) && rec.name) {
          D.providers.push({
            id, name: rec.name, desc: 'Custom OpenAI-compatible provider.',
            endpoint: (rec.baseUrl || '').replace(/^https?:\/\//, ''),
            key: rec.hasKey ? '••••••••••••' : '', connected: !!rec.connected,
            models: rec.models || [],
          });
        }
      }
      applyMcpStatus(saved.mcpStatus || {});
      // Servers reconnect in the background; refresh when verified.
      pollMcpStatus();
      // First run is completely empty: no seeded AI model, no fake
      // conversations or projects. The user adds their own API key and
      // enables their own models. (Bundled Whisper is voice-only.)
      D.projects.length = 0;
      if (D.conversations) D.conversations.length = 0;
      D.state.project = null;
      if (!D.enabledModels().length) D.state.model = null;
      D.renderSidebar(); D.renderCompTop(); D.goHome();
      if (saved.projectPath) {
        project = await V.project.tree().catch(() => null);
        if (project) applyProject(false);
      }
      D.applyThemeVars(); D.applyFont(); D.applyFontSize(); D.refreshModelLabel();
      // Login shows on first open only; a saved (mock) login goes straight
      // into the app until the user signs out.
      if (saved.login && D.hideLogin) D.hideLogin();
      if (!saved.encryptionAvailable) {
        setTimeout(() => D.toast('Note: OS keychain unavailable — API keys are stored obfuscated, not encrypted.'), 1200);
      }
    } catch (e) { /* first run */ }
  }

  let lastSettingsJson = '';
  setInterval(() => {
    const s = D.state;
    const snap = {
      themeMode: s.themeMode, font: s.font, fontSize: s.fontSize,
      accentDark: s.accentDark, accentLight: s.accentLight, contrast: s.contrast,
      voiceLangCode: s.voiceLangCode, model: s.model, preset: s.preset,
      sendKey: s.sendKey, queue: s.queue, dark: s.dark, light: s.light,
    };
    const json = JSON.stringify(snap);
    if (json !== lastSettingsJson) { lastSettingsJson = json; V.settings.set(snap).catch(() => {}); }
  }, 1000);

  function providerById(id) { return D.providers.find((p) => p.id === id); }
  function persistModels(p) { V.providers.setModels(p.id, p.models).catch(() => {}); }

  /* Provider buttons: capture-phase interception replaces the design mocks. */
  document.addEventListener('click', async (ev) => {
    const save = ev.target.closest('[data-savekey]');
    const test = ev.target.closest('[data-test]');
    const fetchBtn = ev.target.closest('[data-fetch]');
    const disc = ev.target.closest('[data-disconnect]');
    const custom = ev.target.closest('#customAdd');
    if (!save && !test && !fetchBtn && !disc && !custom) return;
    ev.preventDefault(); ev.stopPropagation();
    try {
      if (custom) {
        const name = $('#customName').value.trim();
        const url = $('#customUrl').value.trim();
        const key = $('#customKey').value.trim();
        const modelId = $('#customModel').value.trim();
        if (!name || !url || key.length < 10) { D.toast('Enter name, base URL and a valid API key.'); return; }
        const id = 'custom' + Date.now();
        await V.providers.saveKey(id, key, { baseUrl: url, name });
        const models = modelId ? [{ name: modelId, id: modelId, on: true }] : [];
        await V.providers.setModels(id, models);
        D.providers.push({ id, name, desc: 'Custom OpenAI-compatible provider.', endpoint: url.replace(/^https?:\/\//, ''), key: '••••••••••••', connected: true, models });
        D.refreshModelLabel(); D.renderSettingsPage('providers');
        D.toast(name + ' added');
        return;
      }
      const btn = save || test || fetchBtn || disc;
      const id = btn.dataset.savekey || btn.dataset.test || btn.dataset.fetch || btn.dataset.disconnect;
      const p = providerById(id);
      if (!p) return;
      const input = document.querySelector(`[data-key="${id}"]`);
      const typed = input ? input.value.trim() : '';
      const key = typed && !typed.includes('•') ? typed : '';
      if (disc) {
        await V.providers.disconnect(id);
        p.connected = false; p.key = '';
        D.refreshModelLabel(); D.renderSettingsPage('providers');
        D.toast(p.name + ' disconnected — its models left the chat selector');
        return;
      }
      if (save) {
        if (!p.local && !key) { D.toast('Paste a valid ' + p.name + ' API key first.'); return; }
        btn.disabled = true; btn.textContent = 'Testing…';
        const res = await V.providers.test(id, key || undefined);
        await V.providers.saveKey(id, key);
        p.connected = true; p.key = '••••••••••••';
        if (res.models && res.models.length) {
          const prevOn = new Set(p.models.filter((m) => m.on).map((m) => m.id));
          p.models = res.models.map((m) => ({ ...m, on: prevOn.has(m.id) }));
          if (!p.models.some((m) => m.on)) p.models[0].on = true;
          persistModels(p);
        }
        D.refreshModelLabel(); D.renderSettingsPage('providers');
        D.toast(p.name + ' connected — enabled models now appear in chat');
        return;
      }
      if (test) {
        btn.disabled = true; btn.textContent = 'Testing…';
        const res = await V.providers.test(id, key || undefined);
        btn.disabled = false; btn.textContent = 'Test';
        D.toast(p.name + ' connection OK — ' + res.modelCount + ' models available');
        return;
      }
      if (fetchBtn) {
        btn.disabled = true; btn.textContent = 'Fetching…';
        p.models = await V.providers.fetchModels(id);
        p.connected = true;
        D.refreshModelLabel(); D.renderSettingsPage('providers');
        D.toast('Fetched ' + p.models.length + ' models from ' + p.name);
      }
    } catch (e) {
      D.toast(errText(e));
      D.renderSettingsPage('providers');
    }
  }, true);

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-model-switch]');
    if (!t) return;
    const pid = t.dataset.modelSwitch.split(':')[0];
    setTimeout(() => { const p = providerById(pid); if (p) persistModels(p); }, 50);
  }, true);

  /* ---------- window controls (real) ---------- */
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-win]');
    if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    if (b.dataset.win === 'min') V.win.minimize();
    else if (b.dataset.win === 'max') V.win.maximize();
    else if (b.dataset.win === 'close') V.win.close();
  }, true);
  // Keep the design's maximized state (rounded workspace frame + restore
  // icon) in sync with the real Electron window.
  if (V.win.onMaximized) {
    V.win.onMaximized((maximized) => {
      document.body.classList.toggle('win-max', !!maximized);
      if (D.syncWinMax) D.syncWinMax();
    });
  }

  /* ---------- real login ---------- */
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-login]');
    if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    if (b.dataset.login === 'github') {
      const label = b.querySelector('.login-btn-label');
      const old = label ? label.textContent : '';
      b.disabled = true; b.classList.add('loading');
      try {
        const start = await V.auth.githubStart();
        if (label) label.textContent = 'Code: ' + start.userCode;
        D.toast('Browser mein ye code dalen: ' + start.userCode);
        const profile = await V.auth.githubWait();
        if (D.hideLogin) D.hideLogin();
        D.toast('Signed in as ' + (profile.email || profile.name || 'GitHub user'));
      } catch (e) {
        D.toast(errText(e));
      } finally {
        b.disabled = false; b.classList.remove('loading');
        if (label) label.textContent = old;
      }
      return;
    }
    const label = b.querySelector('.login-btn-label');
    const old = label ? label.textContent : '';
    b.disabled = true; b.classList.add('loading');
    if (label) label.textContent = 'Waiting for Google sign-in…';
    try {
      const profile = await V.auth.google();
      if (D.hideLogin) D.hideLogin();
      D.toast('Signed in as ' + (profile.email || profile.name || 'Google user'));
    } catch (e) {
      D.toast(errText(e));
    } finally {
      b.disabled = false; b.classList.remove('loading');
      if (label) label.textContent = old;
    }
  }, true);
  window.__vertexSignOut = () => V.settings.setLogin(null).catch(() => {});


  /* ---------- live working state (Antigravity-style) ---------- */
  let activeWork = null; // {addStep, finish}
  function startWorking(holder, firstStep) {
    const startedAt = Date.now();
    const wrap = document.createElement('div');
    wrap.innerHTML = '<button class="worked" type="button"><span class="ms cust-spin">progress_activity</span>'
      + '<span class="worked-label">Working… 0s</span><span class="ms">expand_more</span></button>'
      + '<div class="worked-detail"></div>';
    holder.innerHTML = '';
    holder.appendChild(wrap);
    const answer = document.createElement('div');
    holder.appendChild(answer);
    const label = wrap.querySelector('.worked-label');
    const detail = wrap.querySelector('.worked-detail');
    const chevron = wrap.querySelectorAll('.ms')[1];
    wrap.querySelector('.worked').addEventListener('click', () => {
      detail.hidden = !detail.hidden;
      chevron.textContent = detail.hidden ? 'chevron_right' : 'expand_more';
    });
    const timer = setInterval(() => {
      label.textContent = 'Working… ' + Math.floor((Date.now() - startedAt) / 1000) + 's';
    }, 250);
    const stepEls = new Map();
    function addStep(key, text, status) {
      let el = stepEls.get(key);
      if (!el) {
        el = document.createElement('div');
        stepEls.set(key, el);
        detail.appendChild(el);
      }
      const icon = status === 'done' ? 'check_circle'
        : status === 'error' ? 'error'
        : status === 'denied' ? 'block' : 'progress_activity';
      el.innerHTML = '<span class="ms' + (status === 'running' ? ' cust-spin' : '') + '" style="font-size:1rem;vertical-align:-3px">'
        + icon + '</span> ' + esc(text);
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
      return el;
    }
    if (firstStep) addStep('first', firstStep, 'running');
    const work = {
      answer,
      addStep,
      finish(ok) {
        clearInterval(timer);
        const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        wrap.querySelector('.worked').innerHTML = 'Worked for ' + secs + 's <span class="ms">chevron_right</span>';
        detail.hidden = true;
        if (activeWork === work) activeWork = null;
        return secs;
      },
    };
    activeWork = work;
    return work;
  }
  if (V.chat.onStep) {
    V.chat.onStep((step) => {
      if (!activeWork) return;
      const key = step.serverId + ':' + step.toolName;
      const label = 'MCP ' + step.serverId + ' · ' + step.toolName
        + (step.detail ? ' — ' + step.detail : '');
      activeWork.addStep(key, label, step.status);
    });
  }

  /* ---------- real chat ---------- */
  function selectedProviderModel() {
    const name = D.currentModel();
    for (const p of D.providers) {
      if (!p.connected) continue;
      const m = p.models.find((x) => x.on && x.name === name);
      if (m) return { provider: p, model: m };
    }
    return null;
  }
  function systemPrompt(lang) {
    let s = 'You are Vertex, a desktop AI development agent. Be concise and practical.';
    if (lang === 'ur') s += ' Reply in Urdu script.';
    else if (lang === 'roman') s += ' Reply in Roman Urdu.';
    else if (lang === 'hi') s += ' Reply in Hindi.';
    else s += ' Reply in English unless the user writes in another language, then match it.';
    if (project) s += ' Current project folder: ' + project.path;
    return s;
  }

  async function runCommandWithApproval(cmd, holder) {
    const card = document.createElement('div');
    card.className = 'approval-card';
    card.innerHTML = '<div class="ap-body"><div class="ap-title">Run command? <span class="pending-badge">Pending</span></div>'
      + '<div class="ap-detail">Vertex wants to run <code>' + esc(cmd) + '</code>'
      + (project ? ' in ' + esc(project.name) : '') + '</div></div>'
      + '<div class="ap-actions"><button class="btn" data-ap="deny">Deny</button>'
      + '<button class="btn" data-ap="once">Allow Once</button>'
      + '<button class="btn primary" data-ap="chat">Allow in This Chat</button></div>';
    holder.appendChild(card);
    const choice = allowCommandsInChat ? 'once' : await new Promise((resolve) => {
      card.addEventListener('click', (e) => {
        const b = e.target.closest('[data-ap]');
        if (b) resolve(b.dataset.ap);
      });
    });
    card.remove();
    if (choice === 'deny') { holder.innerHTML = '<div class="agent-msg">Command denied.</div>'; return; }
    if (choice === 'chat') allowCommandsInChat = true;
    const work = startWorking(holder, 'Running command: ' + cmd);
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    const msg = document.createElement('div');
    msg.className = 'agent-msg';
    msg.appendChild(pre);
    work.answer.appendChild(msg);
    const runId = 'run' + Date.now();
    const chunkHandler = (data) => {
      if (data.runId !== runId) return;
      pre.textContent += data.chunk;
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    };
    if (V.terminal.onChunk) V.terminal.onChunk(chunkHandler);
    const res = await V.terminal.run(cmd, runId);
    if (!pre.textContent) pre.textContent = res.output || '(no output)';
    const meta = document.createElement('div');
    meta.style.opacity = '.65';
    meta.textContent = 'Exit code ' + res.code + ' · ' + res.cwd;
    msg.appendChild(meta);
    work.addStep('first', 'Ran command: ' + cmd, res.code === 0 ? 'done' : 'error');
    work.finish(res.code === 0);
  }

  window.__vertexRealChat = async function (text, holder, lang) {
    currentChatHolder = holder;
    const runMatch = text.match(/^\/?run\s*:\s*(.+)$/i) || text.match(/^run command:\s*(.+)$/i);
    if (runMatch) { await runCommandWithApproval(runMatch[1].trim(), holder); return; }
    const sel = selectedProviderModel();
    if (!sel) {
      holder.innerHTML = '<div class="agent-msg">Connect a provider and enable a model first — Settings &gt; Providers &amp; API Keys.</div>';
      return;
    }
    const work = startWorking(holder, 'Thinking with ' + sel.model.name + '…');
    chatHistory.push({ role: 'user', content: text });
    try {
      const reply = await V.chat.send(sel.provider.id, sel.model.id, [
        { role: 'system', content: systemPrompt(lang) },
        ...chatHistory.slice(-20),
      ]);
      chatHistory.push({ role: 'assistant', content: reply });
      work.addStep('first', 'Reply from ' + sel.model.name, 'done');
      work.finish(true);
      const rtl = /[\u0600-\u06FF]/.test(reply);
      work.answer.innerHTML = '<div class="agent-msg' + (rtl ? ' urdu-text' : '') + '"' + (rtl ? ' dir="rtl" lang="ur"' : '') + '></div>';
      const el = work.answer.firstChild;
      // Typewriter reveal (provider reply is complete; streaming is M2).
      let i = 0;
      const step = Math.max(1, Math.floor(reply.length / 120));
      const timer = setInterval(() => {
        i = Math.min(reply.length, i + step);
        el.textContent = reply.slice(0, i);
        const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
        if (i >= reply.length) clearInterval(timer);
      }, 16);
    } catch (e) {
      chatHistory.pop();
      work.addStep('first', 'Failed: ' + errText(e), 'error');
      work.finish(false);
      work.answer.innerHTML = '<div class="agent-msg">⚠ ' + esc(errText(e)) + '</div>';
    }
  };

  /* ---------- project folder + real files ---------- */
  function syncFilesButton() {
    document.querySelectorAll('[data-ov="files"]').forEach((b) => {
      b.disabled = !project;
      b.style.opacity = project ? '' : '.45';
      b.style.pointerEvents = project ? '' : 'none';
      b.title = project ? 'Files' : 'Select a project first';
      b.setAttribute('aria-disabled', String(!project));
    });
  }
  const filesBtnObserver = new MutationObserver(syncFilesButton);
  filesBtnObserver.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-ov="files"]');
    if (!b) return;
    if (!project) {
      ev.preventDefault(); ev.stopPropagation();
      D.toast('Select a project first — Files shows the selected project.');
      return;
    }
    // Refresh the tree so Files always shows the current project.
    V.project.tree().then((res) => { if (res) { project = res; } }).catch(() => {});
  }, true);

  function applyProject(announce) {
    if (!project) return;
    D.state.project = project.name;
    if (!D.projects.some((p) => p.name === project.name)) {
      D.projects.unshift({ name: project.name, convs: [] });
    }
    D.renderSidebar(); D.renderCompTop(); syncFilesButton();
    if (announce) D.toast('Project connected: ' + project.name);
  }
  async function openFolder() {
    const res = await V.project.openFolder();
    if (res) { project = res; applyProject(true); D.openPanel('files'); }
  }
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('#newProjectBtn') || ev.target.closest('#addFolderBtn')) {
      ev.preventDefault(); ev.stopPropagation(); openFolder();
    }
  }, true);

  function treeHTML(nodes) {
    return nodes.map((n) => n.dir
      ? D.folderRow(n.name, treeHTML(n.children || []), false)
      : D.fileRow(n.name, n.path)).join('');
  }
  window.__vertexFilesHTML = function () {
    if (!project) {
      return '<div style="padding:18px"><p style="opacity:.75;margin:0 0 12px">No project folder connected yet.</p>'
        + '<button class="btn primary" id="vertexOpenFolder">Open project folder</button></div>';
    }
    return '<div class="tree">' + D.folderRow(project.name, treeHTML(project.tree), true) + '</div>';
  };
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('#vertexOpenFolder')) openFolder();
  });

  window.__vertexOpenFile = async function (relPath, rp) {
    const head = '<div class="editor-head"><button class="icon-btn" id="editorBack" aria-label="Back to files" data-tip="Back to files"><span class="ms">arrow_back</span></button>'
      + D.iconImg(D.fileIconName(relPath)) + '<span>' + esc(relPath) + '</span></div>';
    const body = rp.querySelector('.rp-body');
    body.innerHTML = head + '<div style="padding:16px;opacity:.7">Loading…</div>';
    try {
      const f = await V.project.readFile(relPath);
      if (f.kind === 'image') {
        body.innerHTML = head
          + '<div class="img-stage" id="imgStage"><img id="imgPreview" data-lightbox tabindex="0" alt="' + esc(relPath) + '" src="' + f.dataUrl + '"></div>'
          + '<div class="img-meta"><span><b id="imgDims">…</b></span><span>' + esc((relPath.split('.').pop() || '').toUpperCase()) + ' image</span>'
          + '<span>' + D.formatBytes(f.size) + '</span><span class="sp"></span><span>Click image to zoom</span></div>';
        const img = $('#imgPreview', rp);
        img.addEventListener('load', () => {
          $('#imgDims', rp).textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' px';
          if (img.naturalWidth <= 128 && img.naturalHeight <= 128) img.classList.add('small');
        });
      } else if (f.kind === 'binary' || f.truncated) {
        body.innerHTML = head + '<div style="padding:16px;opacity:.75">Preview is not available for this file (' + D.formatBytes(f.size) + ').</div>';
      } else {
        body.innerHTML = head + '<div class="code-view">' + D.codePreviewHTML(relPath, f.text) + '</div>';
      }
    } catch (e) {
      body.innerHTML = head + '<div style="padding:16px">⚠ ' + esc(errText(e)) + '</div>';
    }
    const back = $('#editorBack', rp);
    if (back) back.addEventListener('click', () => D.openPanel('files'));
  };

  /* ---------- real terminal ---------- */
  window.__vertexTerminal = async function (cmd, out, rp) {
    if (cmd === 'clear') { out.innerHTML = ''; return; }
    const resEl = document.createElement('div');
    resEl.style.whiteSpace = 'pre-wrap';
    out.appendChild(resEl);
    const runId = 'term' + Date.now();
    if (V.terminal.onChunk) {
      V.terminal.onChunk((data) => {
        if (data.runId !== runId) return;
        resEl.textContent += data.chunk;
        const sc = rp.querySelector('.rp-body'); if (sc) sc.scrollTop = 1e9;
      });
    }
    const res = await V.terminal.run(cmd, runId);
    if (!resEl.textContent) resEl.textContent = (res.output || '').replace(/\n$/, '') || ('(exit ' + res.code + ')');
    const sc = rp.querySelector('.rp-body'); if (sc) sc.scrollTop = 1e9;
  };
  window.__vertexTerminalHTML = function () {
    const cwdLabel = project ? project.path : 'home folder';
    return '<div class="term"><div id="termOut"><span class="dim">Vertex Terminal — ' + esc(cwdLabel) + '</span>\n</div>'
      + '<div class="term-input"><span class="prompt">&gt;</span><input id="termInput" aria-label="Terminal command" placeholder="Type a command and press Enter" autocomplete="off"></div></div>';
  };

  /* ---------- MCP: real connect (stdio / remote OAuth) ---------- */
  let allowMcpInChat = false;
  let lastCustMenuId = null;

  function extById(id) { return D.extensions.find((e) => e.id === id); }

  function applyMcpStatus(status) {
    for (const e of D.extensions) {
      if (!e.mcp) continue;
      const rec = status[e.id];
      if (rec && rec.connected) {
        e.installed = true; e.connected = true; e.setupRequired = false;
        e.enabled = rec.enabled !== false;
        if (rec.tools && rec.tools.length) {
          e.tools = rec.tools.map((name) => ({ name, on: true }));
        }
      } else {
        e.connected = false;
        if (rec && rec.custom) e.installed = true;
        else if (!rec) e.installed = false;
      }
    }
    // Custom servers created in a previous session reappear in the list.
    for (const [id, rec] of Object.entries(status)) {
      if (rec.custom && !extById(id)) {
        D.extensions.push({
          id, name: rec.custom.name || id, desc: 'Custom MCP server', icon: 'ms:extension',
          color: '', section: 'Custom', mcp: true, custom: true,
          installed: true, connected: !!rec.connected, enabled: rec.enabled !== false,
          setupRequired: false,
          tools: (rec.tools || []).map((name) => ({ name, on: true })),
        });
      }
    }
  }

  function refreshMcpViews() {
    if (window.__vertexRefreshCust) window.__vertexRefreshCust();
    const list = $('#mcpList');
    if (list && D.renderSettingsPage) D.renderSettingsPage('mcp');
  }

  let mcpPolls = 0;
  async function pollMcpStatus() {
    try {
      const status = await V.mcp.status();
      applyMcpStatus(status);
      refreshMcpViews();
      const anyConnecting = Object.values(status).some((r) => r.connecting);
      if (anyConnecting && mcpPolls++ < 40) setTimeout(pollMcpStatus, 3000);
    } catch { /* backend not ready yet */ }
  }
  if (V.mcp.onStatusChanged) {
    V.mcp.onStatusChanged((status) => { applyMcpStatus(status); refreshMcpViews(); });
  }

  function secretPrompt(ext, needsSecret) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:9999';
      overlay.innerHTML = '<div role="dialog" aria-label="Connect ' + esc(ext.name) + '" style="background:var(--panel,#141416);color:var(--text,#f4f4f5);border:1px solid var(--border,#2a2a2e);border-radius:16px;max-width:460px;width:92%;padding:26px">'
        + '<div style="display:flex;justify-content:center;margin-bottom:12px">' + D.brandIconHTML(ext, true) + '</div>'
        + '<h3 style="margin:0 0 6px;text-align:center">Connect ' + esc(ext.name) + '</h3>'
        + '<p style="opacity:.75;margin:0 0 14px;text-align:center">Enter your ' + esc(needsSecret.label)
        + '. It is stored encrypted on this computer only.</p>'
        + '<input type="password" id="mcpSecretInput" placeholder="' + esc(needsSecret.placeholder || '') + '" '
        + 'style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#2a2a2e);background:var(--input,#1b1b1e);color:inherit" autocomplete="off">'
        + '<div style="display:flex;gap:10px;justify-content:center;margin-top:16px">'
        + '<button class="btn" data-secret-cancel>Cancel</button>'
        + '<button class="btn primary" data-secret-connect>Connect</button></div></div>';
      document.body.appendChild(overlay);
      const input = overlay.querySelector('#mcpSecretInput');
      input.focus();
      overlay.addEventListener('click', (e) => {
        if (e.target.closest('[data-secret-cancel]')) { overlay.remove(); resolve(null); }
        if (e.target.closest('[data-secret-connect]')) {
          const value = input.value.trim();
          overlay.remove();
          resolve(value || null);
        }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') overlay.querySelector('[data-secret-connect]').click();
      });
    });
  }

  async function connectMcpReal(ext) {
    D.toast('Connecting to ' + ext.name + '…');
    try {
      let res = await V.mcp.connect(ext.id);
      if (res && res.needsSecret) {
        const secret = await secretPrompt(ext, res.needsSecret);
        if (!secret) { D.toast(ext.name + ' not connected'); return false; }
        D.toast('Connecting to ' + ext.name + '…');
        res = await V.mcp.connect(ext.id, secret);
      }
      ext.installed = true; ext.connected = true; ext.enabled = true; ext.setupRequired = false;
      if (res.tools && res.tools.length) ext.tools = res.tools.map((name) => ({ name, on: true }));
      D.toast(ext.name + ' connected — ' + res.toolCount + ' tools available');
      refreshMcpViews();
      return true;
    } catch (e) {
      ext.connected = false;
      D.toast(errText(e));
      refreshMcpViews();
      return false;
    }
  }

  async function disconnectMcpReal(ext, remove) {
    try { await V.mcp.disconnect(ext.id); } catch { /* already down */ }
    ext.connected = false; ext.expanded = false;
    if (remove) ext.installed = false;
    D.toast(ext.name + (remove ? ' removed' : ' disconnected'));
    refreshMcpViews();
  }

  // Design entry points (installExt / removeExt) route here.
  window.__vertexMcpConnect = function (ext, done) {
    connectMcpReal(ext).then((ok) => { if (ok && done) done(); });
  };
  window.__vertexMcpRemove = function (ext) { disconnectMcpReal(ext, true); };

  // Intercept every connect/disconnect/remove control before the design's
  // demo flow can run.
  document.addEventListener('click', async (ev) => {
    const menuBtn = ev.target.closest('[data-cust-menu]');
    if (menuBtn) lastCustMenuId = menuBtn.dataset.custMenu;
    const menuItem = ev.target.closest('.mi2');
    if (menuItem && lastCustMenuId) {
      const label = menuItem.dataset.label;
      const ext = extById(lastCustMenuId);
      if (ext && ext.mcp && ['Connect', 'Complete setup', 'Disconnect', 'Remove', 'Enable', 'Disable'].includes(label)) {
        ev.preventDefault(); ev.stopPropagation();
        document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
        if (label === 'Connect' || label === 'Complete setup') await connectMcpReal(ext);
        else if (label === 'Disconnect') await disconnectMcpReal(ext, false);
        else if (label === 'Remove') await disconnectMcpReal(ext, true);
        else {
          ext.enabled = label === 'Enable';
          await V.mcp.setEnabled(ext.id, ext.enabled).catch(() => {});
          D.toast(ext.name + (ext.enabled ? ' enabled' : ' disabled'));
          refreshMcpViews();
        }
        return;
      }
    }
    const add = ev.target.closest('[data-cust-add]');
    const connect = ev.target.closest('[data-mcp-connect],[data-mcp-setup],[data-cust-setup]');
    const disconnect = ev.target.closest('[data-mcp-disconnect],[data-cust-disconnect]');
    const remove = ev.target.closest('[data-mcp-remove],[data-cust-remove]');
    const enable = ev.target.closest('[data-mcp-enable]');
    if (!add && !connect && !disconnect && !remove && !enable) return;
    const btn = add || connect || disconnect || remove || enable;
    const id = btn.dataset.custAdd || btn.dataset.mcpConnect || btn.dataset.mcpSetup
      || btn.dataset.custSetup || btn.dataset.mcpDisconnect || btn.dataset.custDisconnect
      || btn.dataset.mcpRemove || btn.dataset.custRemove || btn.dataset.mcpEnable;
    const ext = extById(id);
    if (!ext || !ext.mcp) return; // non-MCP plugins keep design behavior
    ev.preventDefault(); ev.stopPropagation();
    if (add || connect) {
      if (!ext.connected) await connectMcpReal(ext);
    } else if (disconnect) await disconnectMcpReal(ext, false);
    else if (remove) await disconnectMcpReal(ext, true);
    else if (enable) {
      ext.enabled = !ext.enabled;
      await V.mcp.setEnabled(ext.id, ext.enabled).catch(() => {});
      D.toast(ext.name + (ext.enabled ? ' enabled' : ' disabled'));
      refreshMcpViews();
    }
  }, true);

  // Custom MCP server form: real test = real connect attempt.
  document.addEventListener('click', async (ev) => {
    const test = ev.target.closest('#mcpTest');
    const add = ev.target.closest('#mcpAdd');
    if (!test && !add) return;
    ev.preventDefault(); ev.stopPropagation();
    const name = ($('#mcpName') || {}).value?.trim();
    const cmd = ($('#mcpCmd') || {}).value?.trim();
    const envText = ($('#mcpEnv') || {}).value?.trim();
    if (!name || !cmd) { D.toast('Enter a server name and command/URL first.'); return; }
    const isRemote = /^https?:\/\//i.test(cmd);
    const id = 'custom-mcp-' + Date.now();
    const custom = isRemote
      ? { type: 'remote', url: cmd, name }
      : { type: 'local', command: cmd, name };
    const btn = test || add;
    btn.disabled = true;
    try {
      const res = await V.mcp.addCustom(id, custom, envText || undefined);
      if (res && res.needsSecret) throw new Error(res.error || 'This server needs a secret value.');
      D.extensions.push({
        id, name, desc: (isRemote ? 'Remote MCP server · ' : 'Local MCP server · ') + cmd,
        icon: 'ms:extension', color: '', section: 'Custom', mcp: true, custom: true,
        installed: true, connected: true, enabled: true, setupRequired: false,
        tools: (res.tools || []).map((t) => ({ name: t, on: true })),
      });
      D.toast(name + ' connected — ' + res.toolCount + ' tools available');
      if (D.renderSettingsPage) D.renderSettingsPage('mcp');
    } catch (e) {
      D.toast(errText(e));
    } finally { btn.disabled = false; }
  }, true);

  /* MCP tool approval card (same pattern as command approval). */
  let currentChatHolder = null;
  if (V.mcp.onApprovalRequest) {
    V.mcp.onApprovalRequest((req) => {
      if (allowMcpInChat) { V.mcp.approvalResponse(req.requestId, true); return; }
      const holder = currentChatHolder || $('#composerWrap') || document.body;
      const card = document.createElement('div');
      card.className = 'approval-card';
      const ext = extById(req.serverId);
      card.innerHTML = '<div class="ap-body"><div class="ap-title">Use MCP tool? '
        + '<span class="pending-badge">Pending</span></div>'
        + '<div class="ap-detail">Vertex wants to use the ' + esc(ext ? ext.name : req.serverId)
        + ' MCP tool <code>' + esc(req.toolName) + '</code>'
        + (req.args && Object.keys(req.args).length
          ? ' with <code>' + esc(JSON.stringify(req.args).slice(0, 300)) + '</code>' : '')
        + '</div></div>'
        + '<div class="ap-actions"><button class="btn" data-ap="deny">Deny</button>'
        + '<button class="btn" data-ap="once">Allow Once</button>'
        + '<button class="btn primary" data-ap="chat">Allow in This Chat</button></div>';
      holder.appendChild(card);
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
      card.addEventListener('click', (e) => {
        const b = e.target.closest('[data-ap]');
        if (!b) return;
        if (b.dataset.ap === 'chat') allowMcpInChat = true;
        V.mcp.approvalResponse(req.requestId, b.dataset.ap !== 'deny');
        card.remove();
      });
    });
  }

  /* ---------- voice: record first, then transcribe (no SpeechRecognition) ---------- */
  let recorder = null, chunks = [], stream = null;
  document.addEventListener('click', async (ev) => {
    const mic = ev.target.closest('#micBtn');
    if (!mic) return;
    ev.preventDefault(); ev.stopPropagation();
    if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks = [];
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = async () => {
        mic.classList.remove('recording');
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (!blob.size) { D.toast('Nothing was recorded.'); return; }
        mic.classList.add('transcribing');
        D.setComposerText('Transcribing…');
        try {
          const wavBlob = await blobToWav16k(blob).catch(() => blob);
          const buf = new Uint8Array(await wavBlob.arrayBuffer());
          let bin = '';
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
          const res = await V.voice.transcribe(btoa(bin), wavBlob.type, D.state.voiceLangCode);
          D.setComposerText(res.text);
          const input = $('#composerInput'); if (input) input.focus();
        } catch (e) {
          D.setComposerText('');
          D.toast(errText(e));
        } finally { mic.classList.remove('transcribing'); }
      };
      recorder.start();
      mic.classList.add('recording'); // red button + waveform from the design
    } catch (e) {
      D.toast('Microphone permission was denied. Allow microphone access for Vertex and try again.');
    }
  }, true);

  /* Decode recorded audio and re-encode as 16kHz mono WAV for whisper.cpp. */
  async function blobToWav16k(blob) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.ceil(audio.duration * rate), rate);
    const src = offline.createBufferSource();
    src.buffer = audio; src.connect(offline.destination); src.start();
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 1, true); view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    writeStr(36, 'data'); view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const v = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
    }
    ctx.close();
    return new Blob([buffer], { type: 'audio/wav' });
  }

  /* Settings > General: optional better voice model (base is bundled). */
  const voiceRowObserver = new MutationObserver(() => {
    const vol = document.querySelector('#voiceVolume');
    if (!vol || document.querySelector('#vertexVoiceModelRow')) return;
    const card = vol.closest('.card');
    if (!card) return;
    const row = document.createElement('div');
    row.className = 'row'; row.id = 'vertexVoiceModelRow';
    row.innerHTML = '<div class="r-body"><div class="r-t">Voice model</div>'
      + '<div class="r-d">Base model is bundled — dictation works offline, free, no key. '
      + 'Download the Small model only if you want better accuracy.</div></div>'
      + '<button class="btn" id="vertexVoiceDownload">Download Small (488 MB)</button>';
    card.appendChild(row);
    row.querySelector('#vertexVoiceDownload').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = 'Downloading… 0%';
      V.voice.onDownloadProgress((pct) => { btn.textContent = 'Downloading… ' + pct + '%'; });
      try {
        await V.voice.downloadModel('small');
        btn.textContent = 'Small model installed';
        D.toast('Better voice model installed');
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Download Small (488 MB)';
        D.toast(errText(err));
      }
    });
  });
  voiceRowObserver.observe(document.body, { childList: true, subtree: true });

  loadState();
})();

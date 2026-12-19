'use strict';
/* Vertex desktop adapter: wires the approved design UI to the real
   Electron backend (window.vertex). Loaded after the design script.
   In a plain browser (no window.vertex) everything stays as designed. */
(function () {
  const isElectron = /Electron/i.test(navigator.userAgent || '');
  if (!window.vertex || !window.__vertexDesign) {
    // In Electron a missing bridge/design is a real failure: say so on
    // screen instead of silently leaving a fake demo that looks usable.
    if (isElectron || window.vertex) {
      const box = document.createElement('div');
      box.setAttribute('role', 'alert');
      box.style.cssText = 'position:fixed;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg,#09090b);color:var(--text,#f4f4f5);font-family:inherit';
      box.innerHTML = '<div style="max-width:480px;border:1px solid var(--border,#333);border-radius:16px;padding:24px;background:var(--panel,#141416)">'
        + '<div style="font-weight:700;font-size:1.1rem;margin-bottom:8px">Vertex could not start</div>'
        + '<p style="line-height:1.6;opacity:.85">The desktop bridge failed to load, so sign-in, chat and projects are unavailable. Please restart Vertex. If this keeps happening, reinstall the latest version.</p></div>';
      document.body.appendChild(box);
    }
    return;
  }
  const V = window.vertex;
  const D = window.__vertexDesign;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  let project = null; // {path,name,tree}
  let chatHistory = [];
  let savedChats = { projects: [], conversations: [] };
  let currentConvId = null;
  let pendingNewConvId = null;
  let pendingCreate = null;
  let allowCommandsInChat = false;

  const esc = D.esc;
  const styleEl = document.createElement('style');
  if (V.platform === 'darwin') document.body.classList.add('platform-darwin');
  styleEl.textContent = [
    'body.platform-darwin .win-controls{display:none!important}',
    'body.platform-darwin .menubar{padding-left:86px}',
    '.approval-card{width:min(970px,100%);background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:14px 16px;display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap}',
    '.approval-card .ap-body{flex:1;min-width:220px}.approval-card .ap-title{font-weight:600;display:flex;gap:8px;align-items:center}',
    '.approval-card .ap-detail{opacity:.8;margin-top:4px;word-break:break-word}.approval-card .ap-actions{display:flex;gap:8px;flex-wrap:wrap}',
    '.pending-badge{font-size:.78rem;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--hover);border:1px solid var(--border);flex:none}',
    '.vertex-pending{width:min(970px,100%);display:flex;align-items:center;gap:8px;border:1px solid var(--border);border-radius:14px;padding:10px 14px;background:var(--panel);flex-wrap:wrap}',
    '.vertex-pending .vp-text{flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.92}',
    '.vertex-pending .vp-edit-input{flex:1;min-width:160px;padding:6px 10px;border-radius:8px;border:1px solid var(--accent);background:var(--input);color:var(--text);font:inherit}',
    '.vertex-pending .vp-actions{display:flex;align-items:center;gap:6px;flex:none}',
    '.vertex-connect-card,.vertex-server-card,.vertex-image-card,.vertex-plan-card{border:1px solid var(--border);border-radius:16px;padding:14px 16px;margin:10px 0;background:var(--card)}',
    '.vertex-connect-card,.vertex-server-card{display:flex;gap:14px;align-items:center;flex-wrap:wrap}',
    '.vertex-server-card .srv-qr svg{width:148px;height:148px;display:block;border-radius:12px;background:#fff;padding:6px}',
    '.vertex-server-card .srv-body{flex:1;min-width:220px;display:flex;flex-direction:column;gap:6px}',
    '.vertex-server-card .srv-head{display:flex;align-items:center;gap:8px;font-weight:600}',
    '.vertex-server-card .srv-dot{width:8px;height:8px;border-radius:50%;background:var(--green,#3fb950);flex:none}',
    '.vertex-server-card .srv-dot.stopped{background:var(--red,#f85149)}',
    '.vertex-server-card .srv-dot.warn{background:#f59e0b}',
    '.vertex-server-card .srv-verified{font-size:.76rem;font-weight:600;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--green,#3fb950) 16%,transparent);color:var(--green,#3fb950);border:1px solid color-mix(in srgb,var(--green,#3fb950) 35%,transparent)}',
    '.vertex-server-card .srv-broken{font-size:.76rem;font-weight:600;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,#f59e0b 18%,transparent);color:#f59e0b;border:1px solid color-mix(in srgb,#f59e0b 40%,transparent)}',
    '.vertex-server-card .srv-err-tail{margin:4px 0 0;padding:8px 10px;border-radius:8px;background:var(--panel);border:1px solid var(--border-soft);font-family:"Source Code Pro",monospace;font-size:.8rem;color:var(--red,#f85149);white-space:pre-wrap;max-height:110px;overflow:auto}',
    '.vertex-server-card .srv-link-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:.92rem;line-height:1.4}',
    '.vertex-server-card .srv-link{color:var(--accent);text-decoration:underline;cursor:pointer;word-break:break-all}',
    '.vertex-server-card .srv-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px}',
    '.vertex-image-card{display:flex;flex-direction:column;gap:10px;max-width:440px}',
    '.vertex-image-card img{max-width:100%;max-height:280px;object-fit:contain;border-radius:10px;background:var(--panel);cursor:zoom-in;align-self:flex-start}',
    '.vertex-image-card .img-card-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:.88rem;color:var(--muted)}',
    '.vertex-plan-card{display:flex;flex-direction:column;gap:6px;max-width:680px}',
    '.vertex-plan-head{display:flex;align-items:center;gap:8px;font-weight:600;font-size:.92rem;color:var(--text);margin-bottom:2px;line-height:1.4}',
    '.vertex-plan-item{display:flex;align-items:center;gap:8px;font-size:.92rem;color:var(--muted);line-height:1.45}',
    '.vertex-plan-item.done{color:var(--text);opacity:.78}',
    '.vertex-plan-item.in_progress{color:var(--text);font-weight:500}',
    '.v-ic{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none;vertical-align:middle}',
    '.v-ic .ms{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;font-size:16px;line-height:1;flex:none}',
    '.v-spin{display:block;width:14px;height:14px;border-radius:50%;border:2px solid color-mix(in srgb,var(--text) 20%,transparent);border-top-color:var(--accent);box-sizing:border-box;flex:none;animation:custSpin .75s linear infinite}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;line-height:1.15;vertical-align:middle}',
    '.btn .ms{display:inline-flex;align-items:center;justify-content:center;line-height:1;flex:none}',
    '.md-code-wrap{border:1px solid var(--border-soft);border-radius:12px;overflow:hidden;margin:8px 0 12px;background:var(--card)}',
    '.md-code-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;background:var(--panel);border-bottom:1px solid var(--border-soft);font-size:.84rem;color:var(--muted)}',
    '.md-code-head .code-lang{font-weight:600;color:var(--text);opacity:.85;display:inline-flex;align-items:center;gap:6px}',
    '.code-copy-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:4px 10px;border-radius:8px;font-size:.82rem;font-weight:500;color:var(--text);background:var(--hover);border:1px solid var(--border);line-height:1.1;transition:background .12s,color .12s}',
    '.code-copy-btn:hover{background:var(--active)}',
    '.code-copy-btn.copied{color:var(--accent);border-color:var(--accent)}',
    '.code-copy-btn .ms{display:inline-flex;align-items:center;justify-content:center;font-size:15px;line-height:1}',
    '.md-code-wrap .md-code{border:0;border-radius:0;margin:0;background:transparent}',
    '.md-code-wrap.is-prompt .md-code{white-space:pre-wrap;word-break:break-word;font-family:var(--ui-font);font-size:.96rem;line-height:1.65;color:var(--text)}',
    '.md-code-wrap.is-prompt .md-code code{font-family:inherit;font-size:inherit;background:none;padding:0}',
    '.msg-actions{display:flex;align-items:center;gap:6px;margin-top:8px;color:var(--faint);font-size:.86rem}',
    '.msg-actions button{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;color:var(--muted);transition:background .12s,color .12s}',
    '.msg-actions button:hover{background:var(--hover);color:var(--text)}',
    '.msg-actions button.on,.msg-actions button.copied{color:var(--accent);background:var(--hover)}',
    '.msg-actions .ms{display:inline-flex;align-items:center;justify-content:center;font-size:16px;line-height:1}',
    '.vertex-narration{font-size:.98rem;line-height:1.55;color:var(--text);margin:8px 0 6px;max-width:860px}',
    '.vertex-narration p{margin:0 0 6px}',
    '.vertex-term-notice{border:1px solid var(--border);border-radius:14px;padding:12px 14px;margin:8px 0;background:var(--card);display:flex;flex-direction:column;gap:8px;max-width:740px}',
    '.vertex-term-notice .vtn-head{display:flex;align-items:center;gap:8px;font-weight:600;font-size:.92rem}',
    '.vertex-term-notice .vtn-links{display:flex;flex-direction:column;gap:5px}',
    '.vertex-term-notice .vtn-actions{display:flex;gap:8px;flex-wrap:wrap}',
    '.term-status{display:flex;align-items:center;gap:8px;padding:6px 10px;margin-bottom:8px;border-radius:10px;background:var(--panel);border:1px solid var(--border);font-size:.88rem;color:var(--muted);flex-wrap:wrap}',
    '.term-status .sp{flex:1}',
    'img[data-logo]{cursor:default!important}',
    '.cust-sticky{background:var(--main)!important}',
    'html[data-theme="light"] .cust-sticky{box-shadow:none}',
    '.conv.active{box-shadow:none!important}',
    '.cust-spin{display:inline-flex!important;align-items:center;justify-content:center;width:18px;height:18px;line-height:1;flex:none;transform-origin:center;animation:custSpin .8s linear infinite!important}',
    '.worked{display:inline-flex;align-items:center;gap:8px;line-height:1.4}',
    '.worked .ms{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;font-size:17px;line-height:1;flex:none}',
    '.worked-detail{display:flex;flex-direction:column;gap:6px;margin-top:6px}',
    '.worked-step{display:flex;flex-direction:column;gap:6px}',
    '.worked-step-row{display:flex;align-items:center;gap:8px;line-height:1.45}',
    '.worked-step-row .ms{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;font-size:16px;line-height:1;flex:none}',
    '.profile .avatar img{width:100%;height:100%;object-fit:cover;border-radius:50%}',
    '.vx-diff-view{overflow:auto;max-width:100%;border:1px solid var(--border);border-radius:12px;font-family:monospace;font-size:.82rem;line-height:1.55}',
    '.vx-diff-line{white-space:pre-wrap;word-break:break-word;padding:2px 10px;min-width:0}',
    '.vx-diff-line.add{background:rgba(63,185,80,.14)}.vx-diff-line.del{background:rgba(248,81,73,.14)}.vx-diff-line.hdr{opacity:.7;font-weight:600}',
    '.diff-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;word-break:break-all}',
  ].join('\n');
  document.head.appendChild(styleEl);

  /* Confirmation + feedback popups (window.prompt/confirm are blocked in Electron) */
  function vertexModal(title, body, actions) {
    return new Promise((resolve) => {
      const ov=document.createElement('div');
      ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px';
      const card=document.createElement('div');
      card.style.cssText='background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:18px;padding:22px;width:min(440px,100%);box-shadow:0 24px 70px rgba(0,0,0,.45)';
      card.innerHTML='<div style="font-weight:650;font-size:1.05rem;margin-bottom:8px">'+esc(title)+'</div><div style="color:var(--muted);line-height:1.55;margin-bottom:16px">'+body+'</div>';
      const row=document.createElement('div'); row.style.cssText='display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap';
      actions.forEach(a=>{const b=document.createElement('button');b.type='button';b.className='btn';b.textContent=a.label;
        if(a.primary)b.style.cssText='background:var(--accent);color:#0b1002;font-weight:650';
        if(a.danger)b.style.cssText='background:#e5484d;color:#fff;font-weight:650';
        b.onclick=()=>{ov.remove();resolve(a.value)};row.appendChild(b);});
      card.appendChild(row); ov.appendChild(card); document.body.appendChild(ov);
      ov.addEventListener('click',e=>{if(e.target===ov){ov.remove();resolve(null)}});
      const ta=card.querySelector('textarea'); if(ta)ta.focus();
    });
  }
  window.__vertexConfirm=(title,body,confirmLabel,danger)=>vertexModal(title,esc(body),[{label:'Cancel',value:false},{label:confirmLabel||'Confirm',value:true,primary:!danger,danger:!!danger}]);
  window.__vertexFeedbackComment=async()=>{
    const p=vertexModal('How was this response?','<textarea id="vfComment" rows="4" placeholder="Write your comment..." style="width:100%;box-sizing:border-box;padding:10px;border-radius:10px;border:1px solid var(--border);background:var(--input);color:var(--text);font:inherit"></textarea>',[{label:'Cancel',value:null},{label:'Send feedback',value:'send',primary:true}]);
    // read textarea before modal closes via observer hack: poll value
    let last=''; const iv=setInterval(()=>{const t=document.querySelector('#vfComment'); if(t)last=t.value;},100);
    const r=await p; clearInterval(iv); return r==='send'?last.trim():null;
  };
  function fmtDuration(secs) {
    secs = Math.max(0, Math.round(secs));
    if (secs < 60) return secs + 's';
    const m = Math.floor(secs / 60); const r = secs % 60;
    if (m < 60) return m + 'm ' + r + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  function composerSlot() { return $('#composerWrap'); }
  function mountAboveComposer(card) {
    const wrap = composerSlot();
    if (!wrap) { document.body.appendChild(card); return; }
    const composer = wrap.querySelector('.composer') || wrap.lastElementChild;
    wrap.insertBefore(card, composer);
    card.scrollIntoView({ block: 'nearest' });
  }
  /* Homepage logo never zooms; only Files images do. */
  document.addEventListener('click', (ev) => {
    const img = ev.target.closest && ev.target.closest('img[data-logo]');
    if (img) { ev.preventDefault(); ev.stopPropagation(); }
  }, true);
  new MutationObserver(() => {
    document.querySelectorAll('img[data-logo][data-lightbox]').forEach((img) => {
      img.removeAttribute('data-lightbox'); img.removeAttribute('tabindex');
    });
  }).observe(document.body, { childList: true, subtree: true });
  D.setComposerText = function (t) {
    const input = document.querySelector('#composerInput');
    if (!input) return;
    input.innerText = t;
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  function errText(e) {
    const t = String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    return t.length > 320 ? t.slice(0, 320) + '…' : t;
  }
  window.__vertexResetChat = function () {
    chatHistory = []; allowCommandsInChat = false;
    try { allowMcpInChat = false; } catch (e) { /* not yet declared */ }
    // goHome() runs for New Conversation too: keep the freshly created
    // empty chat as current, otherwise the open chat is closed.
    currentConvId = pendingNewConvId || null;
    D.state.convId = currentConvId;
    pendingNewConvId = null;
  };

  /* ---------- settings + providers persistence ---------- */
  // Empty first run, immediately: no seeded model/conversations/projects.
  for (const p of D.providers) { p.connected = false; p.key = ''; p.models = []; }
  D.projects.length = 0;
  if (D.conversations) D.conversations.length = 0;
  if (D.fileIndex) D.fileIndex.length = 0;
  D.state.project = null; D.state.model = null;
  // No fake MCP state: design presets (GitHub/Filesystem/Memory "connected")
  // are cleared; only servers verified by tools/list show as connected.
  for (const e of D.extensions) {
    if (e.mcp) { e.connected = false; e.installed = false; e.enabled = false; }
  }
  const mockThread = document.querySelector('#threadView');
  if (mockThread) mockThread.innerHTML = '';
  document.querySelectorAll('input[type="search"], input[placeholder*="Search" i]').forEach((el) => { el.value = ''; el.setAttribute('autocomplete', 'off'); });
  D.renderSidebar(); D.renderCompTop(); D.refreshModelLabel(); D.goHome();

  D.normalizePreset = (preset) => { const p=String(preset||'Turbo').toLowerCase();
    if(p==='cautious'||p==='request review'||p==='ask every time') return 'Request Review';
    if(p==='balanced'||p==='default') return 'Default';
    if(p==='auto') return 'Auto'; return 'Turbo'; };
  let lastPresetSeen = null;
  function defaultTpForPreset(preset) {
    const p = D.normalizePreset ? D.normalizePreset(preset) : String(preset || 'Turbo');
    if (p === 'Turbo') return { read: 'Allow', edit: 'Allow', term: 'Allow', del: 'Allow' };
    if (p === 'Auto') return { read: 'Allow', edit: 'Allow', term: 'Allow', del: 'Ask' };
    if (p === 'Request Review') return { read: 'Ask', edit: 'Ask', term: 'Ask', del: 'Ask' };
    return { read: 'Allow', edit: 'Ask', term: 'Ask', del: 'Ask' };
  }
  async function copyTextReal(text, btn, toastMsg) {
    const str = String(text == null ? '' : text);
    let ok = false;
    if (V.clipboard && V.clipboard.write) {
      try { ok = !!(await V.clipboard.write(str)); } catch { /* fallback */ }
    }
    if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(str); ok = true; } catch { /* fallback */ }
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = str;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch { /* ignore */ }
    }
    if (ok && btn && btn.isConnected) {
      const prevHtml = btn.dataset.prevCopyHtml || btn.innerHTML;
      btn.dataset.prevCopyHtml = prevHtml;
      btn.classList.add('copied');
      const hasTextLabel = btn.textContent.replace(/content_copy|check/g, '').trim().length > 0;
      btn.innerHTML = hasTextLabel
        ? '<span class="ms">check</span><span>Copied</span>'
        : '<span class="ms">check</span>';
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        if (btn.isConnected) {
          btn.classList.remove('copied');
          btn.innerHTML = prevHtml;
        }
      }, 1500);
    }
    D.toast(toastMsg || (ok ? 'Copied to clipboard' : 'Could not copy'));
    return ok;
  }
  window.__vertexCopyText = copyTextReal;
  function playNotifSound(force) {
    try {
      if (!force && (D.state.agentNotifications === false || D.state.notificationSounds === false)) return;
      const vol = Math.max(0, Math.min(100, typeof D.state.notifVolume === 'number' ? D.state.notifVolume : 60)) / 100;
      if (vol <= 0) return;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const now = ctx.currentTime;
      // Distinct Vertex crystalline triad chime (D5 -> A5 -> D6) with soft harmonic shimmer.
      const master = ctx.createGain();
      master.gain.setValueAtTime(Math.max(0.0001, 0.26 * vol), now);
      master.connect(ctx.destination);
      const notes = [
        { freq: 587.33, t: 0.00, dur: 0.26, amp: 0.65, type: 'triangle' },
        { freq: 880.00, t: 0.085, dur: 0.28, amp: 0.72, type: 'triangle' },
        { freq: 1174.66, t: 0.17, dur: 0.42, amp: 0.85, type: 'sine' },
        { freq: 1760.00, t: 0.17, dur: 0.34, amp: 0.24, type: 'sine' },
      ];
      for (const n of notes) {
        const g = ctx.createGain();
        const t0 = now + n.t;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(n.amp, t0 + 0.014);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur);
        g.connect(master);
        const osc = ctx.createOscillator();
        osc.type = n.type;
        osc.frequency.setValueAtTime(n.freq, t0);
        osc.connect(g);
        osc.start(t0);
        osc.stop(t0 + n.dur + 0.02);
      }
      setTimeout(() => ctx.close().catch(() => {}), 750);
    } catch { /* audio unavailable */ }
  }
  window.__vertexPlayNotifSound = () => playNotifSound(true);
  function notifyUser(title, body) {
    if (D.state.agentNotifications === false) return;
    playNotifSound(false);
    if (V.notify) V.notify(title, body, false).catch(() => {});
  }
  async function imageElToPngDataUrl(imgEl) {
    const src = typeof imgEl === 'string' ? imgEl : (imgEl && (imgEl.currentSrc || imgEl.src));
    if (!src) return null;
    if (/^data:image\/png;base64,/i.test(src)) return src;
    return new Promise((resolve) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = im.naturalWidth || imgEl.naturalWidth || 1;
          c.height = im.naturalHeight || imgEl.naturalHeight || 1;
          c.getContext('2d').drawImage(im, 0, 0);
          resolve(c.toDataURL('image/png'));
        } catch { resolve(src.startsWith('data:image/') ? src : null); }
      };
      im.onerror = () => resolve(src.startsWith('data:image/') ? src : null);
      im.src = src;
    });
  }
  async function copyImageReal(imgEl, btn) {
    try {
      const dataUrl = await imageElToPngDataUrl(imgEl);
      if (!dataUrl || !V.clipboard || !V.clipboard.writeImage) {
        D.toast('Could not copy image');
        return false;
      }
      const ok = await V.clipboard.writeImage(dataUrl);
      if (btn && btn.isConnected && ok) {
        const prev = btn.innerHTML;
        btn.innerHTML = '<span class="ms">check</span>';
        setTimeout(() => { if (btn.isConnected) btn.innerHTML = prev; }, 1400);
      }
      D.toast(ok ? 'Image copied to clipboard' : 'Could not copy image');
      return !!ok;
    } catch {
      D.toast('Could not copy image');
      return false;
    }
  }
  window.__vertexCopyImage = copyImageReal;
  const DEFAULT_FREE_MCPS = [
    'github', 'fetch', 'filesystem', 'memory', 'sequentialthinking',
    'chromedevtools', 'puppeteer', 'notion', 'linear', 'figma',
    'supabase', 'vercel', 'cloudflare', 'sentry', 'netlify',
    'atlassian', 'canva', 'stripe',
    'gmail', 'googledrive', 'googledocs', 'googlesheets',
    'googlecalendar', 'googleslides', 'googletasks', 'googlecontacts',
    'hostinger',
    'firebase', 'playwright', 'context7', 'slack', 'dropbox',
    'shopify', 'wordpress', 'zapier', 'mongodb', 'postgresql',
  ];
  function filterFreeMcps(allowedIds) {
    const allow = new Set(Array.isArray(allowedIds) && allowedIds.length ? allowedIds : DEFAULT_FREE_MCPS);
    const localFree = new Set(['fetch', 'filesystem', 'memory', 'sequentialthinking']);
    for (let i = D.extensions.length - 1; i >= 0; i--) {
      const e = D.extensions[i];
      if (!e.mcp) { D.extensions.splice(i, 1); continue; }
      if (!e.custom && !allow.has(e.id)) { D.extensions.splice(i, 1); continue; }
      if (localFree.has(e.id)) {
        e.market = true;
        e.section = 'Reference Servers';
      }
    }
  }
  filterFreeMcps(DEFAULT_FREE_MCPS);
  const REAL_MCP_LINKS = {
    github: { developer: 'GitHub', website: 'https://github.com/github/github-mcp-server', repo: 'https://github.com/github/github-mcp-server', serverUrl: 'https://api.githubcopilot.com/mcp/' },
    fetch: { developer: 'Model Context Protocol', website: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch', repo: 'https://github.com/modelcontextprotocol/servers', serverUrl: 'Built into Vertex' },
    filesystem: { developer: 'Model Context Protocol', website: 'https://www.npmjs.com/package/@modelcontextprotocol/server-filesystem', repo: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem', serverUrl: 'npx -y @modelcontextprotocol/server-filesystem' },
    memory: { developer: 'Model Context Protocol', website: 'https://www.npmjs.com/package/@modelcontextprotocol/server-memory', repo: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory', serverUrl: 'npx -y @modelcontextprotocol/server-memory' },
    sequentialthinking: { developer: 'Model Context Protocol', website: 'https://www.npmjs.com/package/@modelcontextprotocol/server-sequential-thinking', repo: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking', serverUrl: 'npx -y @modelcontextprotocol/server-sequential-thinking' },
    chromedevtools: { developer: 'Google', website: 'https://github.com/ChromeDevTools/chrome-devtools-mcp', repo: 'https://github.com/ChromeDevTools/chrome-devtools-mcp', serverUrl: 'npx -y chrome-devtools-mcp@latest' },
    puppeteer: { developer: 'Model Context Protocol', website: 'https://www.npmjs.com/package/@modelcontextprotocol/server-puppeteer', repo: 'https://github.com/modelcontextprotocol/servers-archived/tree/main/src/puppeteer', serverUrl: 'npx -y @modelcontextprotocol/server-puppeteer' },
    notion: { developer: 'Notion', website: 'https://developers.notion.com/guides/mcp/get-started-with-mcp', repo: 'https://github.com/makenotion/notion-mcp-server', serverUrl: 'https://mcp.notion.com/mcp' },
    linear: { developer: 'Linear', website: 'https://linear.app/docs/mcp', repo: '', serverUrl: 'https://mcp.linear.app/mcp' },
    figma: { developer: 'Figma', website: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation', repo: 'https://github.com/figma/mcp-server-guide', serverUrl: 'https://mcp.figma.com/mcp' },
    supabase: { developer: 'Supabase', website: 'https://supabase.com/docs/guides/getting-started/mcp', repo: 'https://github.com/supabase-community/supabase-mcp', serverUrl: 'https://mcp.supabase.com/mcp' },
    vercel: { developer: 'Vercel', website: 'https://vercel.com/docs/mcp', repo: '', serverUrl: 'https://mcp.vercel.com' },
    cloudflare: { developer: 'Cloudflare', website: 'https://developers.cloudflare.com/agents/model-context-protocol/', repo: 'https://github.com/cloudflare/mcp-server-cloudflare', serverUrl: 'https://mcp.cloudflare.com/mcp' },
    sentry: { developer: 'Sentry', website: 'https://docs.sentry.io/product/sentry-mcp/', repo: 'https://github.com/getsentry/sentry-mcp', serverUrl: 'https://mcp.sentry.dev/mcp' },
    netlify: { developer: 'Netlify', website: 'https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/', repo: 'https://github.com/netlify/netlify-mcp', serverUrl: 'https://mcp.netlify.com/mcp' },
    atlassian: { developer: 'Atlassian', website: 'https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/', repo: '', serverUrl: 'https://mcp.atlassian.com/v2/mcp' },
    canva: { developer: 'Canva', website: 'https://www.canva.dev/blog/developers/canva-mcp-ga/', repo: '', serverUrl: 'https://mcp.canva.com/mcp' },
    stripe: { developer: 'Stripe', website: 'https://docs.stripe.com/mcp', repo: '', serverUrl: 'https://mcp.stripe.com' },
    gmail: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1self' },
    googledrive: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://drivemcp.googleapis.com/mcp/v1self' },
    googledocs: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://docsmcp.googleapis.com/mcp/v1self' },
    googlesheets: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://sheetsmcp.googleapis.com/mcp/v1self' },
    googlecalendar: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://calendarmcp.googleapis.com/mcp/v1self' },
    googleslides: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://slidesmcp.googleapis.com/mcp/v1self' },
    googletasks: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://tasksmcp.googleapis.com/mcp/v1self' },
    googlecontacts: { developer: 'Google', website: 'https://developers.google.com/workspace/guides/configure-mcp-servers', repo: '', serverUrl: 'https://people.googleapis.com/mcp/v1' },
    hostinger: { developer: 'Hostinger', website: 'https://docs.hostinger.com/hostinger-connector/manual-configuration', repo: 'https://github.com/hostinger/mcp', serverUrl: 'https://mcp.hostinger.com' },
    firebase: { developer: 'Google', website: 'https://firebase.google.com/docs/ai-assistance/mcp-server', repo: 'https://github.com/firebase/firebase-tools', serverUrl: 'npx -y firebase-tools@latest mcp' },
    playwright: { developer: 'Microsoft', website: 'https://github.com/microsoft/playwright-mcp', repo: 'https://github.com/microsoft/playwright-mcp', serverUrl: 'npx -y @playwright/mcp@latest' },
    context7: { developer: 'Upstash', website: 'https://context7.com', repo: 'https://github.com/upstash/context7', serverUrl: 'https://mcp.context7.com/mcp/oauth' },
    slack: { developer: 'Slack', website: 'https://docs.slack.dev/ai/mcp-server', repo: '', serverUrl: 'https://mcp.slack.com/mcp' },
    dropbox: { developer: 'Dropbox', website: 'https://help.dropbox.com/integrations/connect-dropbox-mcp-server', repo: '', serverUrl: 'https://mcp.dropbox.com/mcp' },
    shopify: { developer: 'Shopify', website: 'https://shopify.dev/docs/apps/build/ai-toolkit', repo: 'https://github.com/Shopify/Shopify-AI-Toolkit', serverUrl: 'npx -y @shopify/dev-mcp@latest' },
    wordpress: { developer: 'WordPress.com', website: 'https://developer.wordpress.com/docs/mcp/', repo: '', serverUrl: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1' },
    zapier: { developer: 'Zapier', website: 'https://docs.zapier.com/mcp/home', repo: '', serverUrl: 'https://mcp.zapier.com/api/v1/connect' },
    mongodb: { developer: 'MongoDB', website: 'https://www.mongodb.com/docs/mcp-server/get-started/', repo: 'https://github.com/mongodb-js/mongodb-mcp-server', serverUrl: 'npx -y mongodb-mcp-server' },
    postgresql: { developer: 'Model Context Protocol', website: 'https://github.com/modelcontextprotocol/servers-archived/tree/main/src/postgres', repo: 'https://github.com/modelcontextprotocol/servers-archived', serverUrl: 'npx -y @modelcontextprotocol/server-postgres' },
  };
  for (const e of D.extensions) {
    const links = REAL_MCP_LINKS[e.id];
    if (links) Object.assign(e, links);
  }
  /* Settings -> Microphone: only real, currently available input devices.
     Device labels stay blank until mic permission has been granted once, so
     when the user opens the mic dropdown we briefly open the mic (permission
     prompt only then, never at startup), stop it at once, and re-enumerate.
     No hardcoded/fake device names anywhere. */
  let micDevicesLoadedAt = 0;
  async function refreshMicDeviceOptions(requestPermission) {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices || !D.dropdownDefs || !D.dropdownDefs.mic) return false;
      let devs = await navigator.mediaDevices.enumerateDevices();
      let inputs = devs.filter((d) => d.kind === 'audioinput');
      if (requestPermission && inputs.length && !inputs.some((d) => d.label) && navigator.mediaDevices.getUserMedia) {
        try {
          const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
          probe.getTracks().forEach((t) => t.stop());
          devs = await navigator.mediaDevices.enumerateDevices();
          inputs = devs.filter((d) => d.kind === 'audioinput');
        } catch { /* permission denied: fall through with whatever is visible */ }
      }
      let labels = [...new Set(inputs.map((d) => (d.label || '').trim()).filter(Boolean))];
      // Windows/Chromium add "Default - X" / "Communications - X" aliases of a
      // physical mic; "System default" already covers them, so drop the aliases
      // when the real device itself is also listed.
      const physical = labels.filter((l) => !/^(Default|Communications) - /.test(l));
      if (physical.length) labels = physical;
      D.dropdownDefs.mic.options = ['System default', ...labels];
      micDevicesLoadedAt = Date.now();
      // A previously saved mic that is no longer connected (or an old fake
      // hardcoded name) falls back to System default instead of lying.
      if (D.state.mic && !D.dropdownDefs.mic.options.includes(D.state.mic)) {
        D.state.mic = 'System default';
        const btn = document.querySelector('[data-dropdown="mic"]');
        if (btn) {
          btn.dataset.value = D.state.mic;
          const lab = btn.querySelector('[data-dd-label]');
          if (lab) lab.textContent = D.state.mic;
        }
      }
      return inputs.length > 0;
    } catch { return false; }
  }
  window.__vertexRefreshMicDevices = refreshMicDeviceOptions;
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => { micDevicesLoadedAt = 0; refreshMicDeviceOptions(false); });
  }
  // Refresh the real list right before the mic dropdown opens (capture phase
  // runs before the design's own click handler), then reopen it populated.
  document.addEventListener('click', async (ev) => {
    const btn = ev.target.closest && ev.target.closest('[data-dropdown="mic"]');
    if (!btn || btn.dataset.micRefreshing === '1') return;
    if (btn.dataset.micBypass === '1') { btn.dataset.micBypass = ''; return; }
    if (Date.now() - micDevicesLoadedAt < 15000 && D.dropdownDefs && D.dropdownDefs.mic.options.length > 1) return;
    ev.preventDefault(); ev.stopPropagation();
    btn.dataset.micRefreshing = '1';
    const lab = btn.querySelector('[data-dd-label]');
    const prev = lab ? lab.textContent : '';
    if (lab) lab.textContent = 'Checking microphones…';
    const found = await refreshMicDeviceOptions(true);
    btn.dataset.micRefreshing = '';
    if (lab) lab.textContent = D.state.mic || prev || 'System default';
    if (!found) { D.toast('No microphone found on this computer. Connect a microphone, then try again.'); return; }
    btn.dataset.micBypass = '1';
    btn.click();
  }, true);

  async function loadState() {
    try {
      const saved = await V.settings.get();
      if (saved.freeMcpIds) filterFreeMcps(saved.freeMcpIds);
      const s = saved.settings || {};
      for (const k of ['themeMode', 'font', 'fontSize', 'accentDark', 'accentLight', 'contrast', 'voiceLangCode', 'mic', 'model', 'preset', 'sendKey', 'queue', 'steps', 'showProjectName', 'agentNotifications', 'notificationSounds', 'notifVolume', 'preventSleep', 'launchAtLogin', 'runInBackground', 'autoArchive', 'confirmDelete']) {
        if (s[k] !== undefined) D.state[k] = s[k];
      }
      if (s.projectRules && typeof s.projectRules === 'object') D.state.projectRules = { ...s.projectRules };
      D.state.archivedConvIds = Array.isArray(s.archivedConvIds) ? s.archivedConvIds.filter((x) => typeof x === 'string') : [];
      D.state.mcpToolStates = (s.mcpToolStates && typeof s.mcpToolStates === 'object') ? s.mcpToolStates : {};
      if (!D.state.font) D.state.font = 'Vertex Sans';
      if (!D.state.fontSize) D.state.fontSize = '14px';
      D.state.preset = D.normalizePreset ? D.normalizePreset(D.state.preset) : (D.state.preset || 'Turbo');
      D.state.toolPermissions = s.toolPermissions
        ? { ...defaultTpForPreset(D.state.preset), ...s.toolPermissions }
        : defaultTpForPreset(D.state.preset);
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
      window.__vertexNotifSettings = s;
      applyMcpStatus(saved.mcpStatus || {});
      // Servers reconnect in the background; refresh when verified.
      pollMcpStatus();
      // Restore saved projects + conversations (real local persistence).
      // First run has none: no seeded model, no fake chats/projects.
      try { savedChats = await V.chats.get(); } catch (e) { savedChats = { projects: [], conversations: [] }; }
      // Prune leftover empty "New conversation" placeholders. Auto-archive
      // only marks old chats archived (restorable) — it never deletes them.
      if (savedChats && Array.isArray(savedChats.conversations)) {
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
        const emptyIds = savedChats.conversations
          .filter((c) => (!c.messages || !c.messages.length) && c.title === 'New conversation')
          .map((c) => c.id);
        if (emptyIds.length) {
          savedChats.conversations = savedChats.conversations.filter((c) => !emptyIds.includes(c.id));
          emptyIds.forEach((id) => V.chats.deleteConversation(id).catch(() => {}));
        }
        if (D.state.autoArchive) {
          const oldIds = savedChats.conversations
            .filter((c) => !c.pinned && (Number(c.updatedAt) || 0) < cutoff)
            .map((c) => c.id);
          const known = new Set(D.state.archivedConvIds || []);
          let changed = false;
          oldIds.forEach((id) => { if (!known.has(id)) { known.add(id); changed = true; } });
          if (changed) {
            D.state.archivedConvIds = [...known];
            pendingSettingsFlush = true;
          }
        }
      }
      syncDesignLists();
      D.state.project = null;
      if (!D.enabledModels().length) D.state.model = null;
      D.renderSidebar(); D.renderCompTop(); D.goHome();
      if (saved.projectPath) {
        project = await V.project.tree().catch(() => null);
        if (project) applyProject(false);
      }
      D.applyThemeVars(); D.applyFont(D.state.font); D.applyFontSize(D.state.fontSize); D.refreshModelLabel();
      if (D.updatePermButton) D.updatePermButton();
      refreshMicDeviceOptions(false);
      if (saved.login) {
        window.__vertexSetProfile(saved.login);
        const loginEl = document.querySelector('#loginScreen');
        if (loginEl && !loginEl.hidden && D.hideLogin) D.hideLogin();
      }
      if (!saved.encryptionAvailable) {
        setTimeout(() => D.toast('Note: OS keychain unavailable — API keys are stored obfuscated, not encrypted.'), 1200);
      }
    } catch (e) { /* first run */ }
  }

  let lastSettingsJson = '';
  function buildSettingsSnapshot() {
    const s = D.state;
    return {
      themeMode: s.themeMode,
      font: s.font || 'Vertex Sans',
      fontSize: s.fontSize || '14px',
      accentDark: s.accentDark, accentLight: s.accentLight, contrast: s.contrast,
      voiceLangCode: s.voiceLangCode, mic: s.mic, model: s.model, preset: s.preset,
      toolPermissions: s.toolPermissions || defaultTpForPreset(s.preset),
      agentNotifications: s.agentNotifications !== false,
      notificationSounds: s.notificationSounds !== false,
      notifVolume: typeof s.notifVolume === 'number' ? s.notifVolume : 60,
      preventSleep: s.preventSleep !== false,
      launchAtLogin: !!s.launchAtLogin,
      runInBackground: s.runInBackground !== false,
      autoArchive: !!s.autoArchive,
      confirmDelete: !!s.confirmDelete,
      projectRules: s.projectRules || {},
      archivedConvIds: Array.isArray(s.archivedConvIds) ? s.archivedConvIds : [],
      mcpToolStates: (s.mcpToolStates && typeof s.mcpToolStates === 'object') ? s.mcpToolStates : {},
      steps: s.steps || 'Default',
      showProjectName: s.showProjectName !== false,
      rpanelWidth: s.rpanelWidth || null,
      sendKey: s.sendKey, queue: s.queue, dark: s.dark, light: s.light,
    };
  }
  let settingsLoaded=false;
  let pendingSettingsFlush=false;
  function persistSettingsNow() {
    if(!settingsLoaded) return;
    const norm = D.normalizePreset(D.state.preset);
    if (lastPresetSeen !== null && norm !== lastPresetSeen) D.state.toolPermissions = defaultTpForPreset(norm);
    lastPresetSeen = norm;
    const snap = buildSettingsSnapshot();
    const json = JSON.stringify(snap);
    if (json !== lastSettingsJson) {
      lastSettingsJson = json;
      window.__vertexNotifSettings = snap;
      V.settings.set(snap).catch(() => {});
    }
  }
  window.__vertexPersistSettings = persistSettingsNow;
  setInterval(persistSettingsNow, 1000);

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
        custom.disabled = true; custom.textContent = 'Testing…';
        // Verify first: nothing is saved or shown connected unless the
        // provider actually answers with this key and base URL.
        const res = await V.providers.test(id, key, url);
        if (!res || res.ok !== true) throw new Error((res && res.error) || 'Provider test failed — check the base URL and API key.');
        const returned = Array.isArray(res.models) ? res.models : [];
        let models = returned.map((m) => ({ ...m, on: modelId ? m.id === modelId : false }));
        const modelVerified = !modelId || models.some((m) => m.id === modelId);
        if (models.length && !models.some((m) => m.on)) models[0].on = true;
        await V.providers.saveKey(id, key, { baseUrl: url, name });
        await V.providers.setModels(id, models);
        D.providers.push({ id, name, desc: 'Custom OpenAI-compatible provider.', endpoint: url.replace(/^https?:\/\//, ''), key: '••••••••••••', connected: true, models });
        D.refreshModelLabel(); D.renderSettingsPage('providers');
        D.toast(modelVerified
          ? name + ' connected — ' + models.length + ' models verified'
          : name + ' connected, but model "' + modelId + '" was not returned by the provider, so it was not enabled.');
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
        if (!(await window.__vertexConfirm('Remove API key?', 'Remove the ' + p.name + ' API key? Its models will disappear from chat.', 'Remove', true))) return;
        await V.providers.disconnect(id);
        p.connected = false; p.key = ''; p.models = []; if (D.state.model && D.state.model.providerId === id) D.state.model = null;
        D.refreshModelLabel(); D.renderSettingsPage('providers');
        D.toast(p.name + ' disconnected — its models left the chat selector');
        return;
      }
      if (save) {
        if (!p.local && !navigator.onLine) { D.toast('No internet connection — check your internet and try again.'); return; }
        if (!p.local && !key) { D.toast('Paste a valid ' + p.name + ' API key first.'); return; }
        btn.disabled = true; btn.textContent = 'Testing…';
        const res = await V.providers.test(id, key || undefined);
        if (!res || res.ok !== true) throw new Error((res && res.error) || 'Provider test failed.');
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
        if (!p.local && !navigator.onLine) { D.toast('No internet connection — check your internet and try again.'); return; }
        btn.disabled = true; btn.textContent = 'Testing…';
        const res = await V.providers.test(id, key || undefined);
        if (!res || res.ok !== true) throw new Error((res && res.error) || 'Provider test failed.');
        btn.disabled = false; btn.textContent = 'Test';
        D.toast(p.name + ' connection OK — ' + res.modelCount + ' models available');
        return;
      }
      if (fetchBtn) {
        if (!p.local && !navigator.onLine) { D.toast('No internet connection — check your internet and try again.'); return; }
        btn.disabled = true; btn.textContent = 'Fetching…';
        const fetched = await V.providers.fetchModels(id);
        if (!Array.isArray(fetched)) throw new Error('Provider did not return a model list.');
        p.models = fetched;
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

  window.__vertexQuit = () => { if (V.win.quit) V.win.quit(); else V.win.close(); };
  window.__vertexWindowAction = (kind) => {
    if (kind === 'min') V.win.minimize();
    else if (kind === 'max') V.win.maximize();
    else if (kind === 'close') V.win.close();
    else if (kind === 'quit') window.__vertexQuit();
  };

  /* ---------- real login ---------- */
  let loginAttempt = 0;
  function loginErrorBox() { return document.querySelector('#loginError'); }
  function showLoginError(msg) {
    const box = loginErrorBox();
    if (box) { box.textContent = msg; box.hidden = !msg; }
  }
  document.addEventListener('click', async (ev) => {
    const cancelBtn = ev.target.closest('#loginCancelBtn');
    if (cancelBtn) {
      ev.preventDefault(); ev.stopPropagation();
      loginAttempt++; // stale promise results are ignored after cancel
      cancelBtn.hidden = true;
      document.querySelectorAll('[data-login]').forEach((x) => {
        x.disabled = false; x.removeAttribute('aria-disabled'); x.classList.remove('loading');
        const l = x.querySelector('.login-btn-label');
        if (l && x.dataset.label) l.textContent = x.dataset.label;
      });
      const scr = document.querySelector('#loginScreen');
      if (scr) { scr.classList.remove('busy'); scr.removeAttribute('aria-busy'); }
      showLoginError('Sign-in cancelled. Choose Google or GitHub to try again.');
      if (V.auth && V.auth.cancel) {
        try { await V.auth.cancel(); } catch (e) { showLoginError('Sign-in cancelled here, but cancelling in the browser failed: ' + errText(e)); }
      }
      return;
    }
    const b = ev.target.closest('[data-login]');
    if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    const attempt = ++loginAttempt;
    const providerName = b.dataset.login === 'github' ? 'GitHub' : 'Google';
    showLoginError('');
    const buttons = [...document.querySelectorAll('[data-login]')];
    const labels = buttons.map((x) => {
      const l = x.querySelector('.login-btn-label');
      return { x, l, old: x.dataset.label || (l ? l.textContent : '') };
    });
    buttons.forEach((x) => { x.disabled = true; x.setAttribute('aria-disabled', 'true'); });
    b.classList.add('loading');
    const label = b.querySelector('.login-btn-label');
    if (label) label.textContent = b.dataset.login === 'github'
      ? 'Waiting for GitHub authorization…' : 'Waiting for Google sign-in…';
    const scr = document.querySelector('#loginScreen');
    if (scr) { scr.classList.add('busy'); scr.setAttribute('aria-busy', 'true'); }
    const cancel = document.querySelector('#loginCancelBtn');
    if (cancel) cancel.hidden = false;
    const withTimeout = (promise) => Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error(providerName + ' sign-in timed out waiting for browser authorization. Finish signing in in your browser, or try again.')), 90 * 1000)),
    ]);
    try {
      let profile;
      if (b.dataset.login === 'github') {
        await V.auth.githubStart();
        if (attempt !== loginAttempt) return;
        profile = await withTimeout(V.auth.githubWait());
      } else {
        profile = await withTimeout(V.auth.google());
      }
      if (attempt !== loginAttempt) return; // cancelled while waiting
      if (!profile || (!profile.email && !profile.name)) {
        throw new Error(providerName + ' sign-in did not return an account. Please try again.');
      }
      showLoginError('');
      window.__vertexSetProfile(profile);
      if (D.hideLogin) D.hideLogin();
      D.toast('Signed in as ' + (profile.email || profile.name));
    } catch (e) {
      if (attempt !== loginAttempt) return;
      const raw = String((e && e.message) || e || '');
      const msg = /blocked/i.test(raw)
        ? 'This account has been blocked by the administrator. You cannot sign in to Vertex.'
        : providerName + ' sign-in failed: ' + errText(e);
      showLoginError(msg);
      D.toast(msg);
    } finally {
      if (attempt === loginAttempt) {
        if (cancel) cancel.hidden = true;
        if (scr) { scr.classList.remove('busy'); scr.removeAttribute('aria-busy'); }
        labels.forEach(({ x, l, old }) => {
          x.disabled = false; x.removeAttribute('aria-disabled');
          x.classList.remove('loading');
          if (l) l.textContent = old;
        });
      }
    }
  }, true);
  if (V.auth && V.auth.onBlocked) V.auth.onBlocked((msg) => { D.toast(msg || 'This account has been blocked by the administrator.'); setTimeout(() => location.reload(), 1500); });
  let currentProfile = null;
  function providerLabel(prof) {
    if (!prof) return '';
    if (prof.provider === 'github') return 'GitHub';
    if (prof.provider === 'google') return 'Google';
    return '';
  }
  function renderProfile() {
    const prof = currentProfile;
    const prov = providerLabel(prof);
    if (D.setAuthMethod) D.setAuthMethod(prof ? prof.provider : null);
    document.querySelectorAll('#profileBtn').forEach((btn) => {
      const av = btn.querySelector('.avatar');
      const pn = btn.querySelector('.pn');
      const pe = btn.querySelector('.pe');
      if (prof) {
        const wantPn = prof.name || prof.email || (prov ? 'Signed in with ' + prov : 'Signed in');
        const wantPe = prof.email || (prov ? 'Signed in with ' + prov : 'Signed in');
        if (pn && pn.textContent !== wantPn) pn.textContent = wantPn;
        if (pe && pe.textContent !== wantPe) pe.textContent = wantPe;
        if (av) {
          if (prof.picture) {
            if (av.dataset.pic !== prof.picture) {
              av.dataset.pic = prof.picture;
              av.innerHTML = '<img src="' + esc(prof.picture) + '" alt="">';
            }
          } else {
            const initial = (prof.name || prof.email || '?').trim().charAt(0).toUpperCase() || '?';
            if (av.dataset.pic || av.textContent !== initial) {
              delete av.dataset.pic;
              av.textContent = initial;
            }
          }
        }
      } else {
        if (pn && pn.textContent !== 'Not signed in') pn.textContent = 'Not signed in';
        if (pe && pe.textContent !== 'Not signed in') pe.textContent = 'Not signed in';
        if (av && (av.dataset.pic || av.textContent !== '?')) {
          delete av.dataset.pic;
          av.textContent = '?';
        }
      }
    });
    // Settings > General account row: find it via the Sign out button.
    const signOutBtn = document.querySelector('#signOutBtn');
    const row = signOutBtn && signOutBtn.closest('.row');
    if (row) {
      const t = row.querySelector('.r-t');
      const d = row.querySelector('.r-d');
      const wantName = prof ? (prof.name || prof.email || 'Account') : 'Not signed in';
      const wantDesc = prof
        ? [prof.email, prov ? 'Signed in with ' + prov : ''].filter(Boolean).join(' · ')
          + '. Your API keys stay on this computer; messages and file content you send go to your chosen AI provider, and MCP calls go to that MCP service.'
        : 'Your API keys stay on this computer; messages and file content you send go to your chosen AI provider, and MCP calls go to that MCP service.';
      if (t && t.textContent !== wantName) t.textContent = wantName;
      if (d && d.textContent !== wantDesc) d.textContent = wantDesc;
    }
    if (prof) {
      const wantMenu = (prof.name || '') + (prof.email ? ' · ' + prof.email : '');
      document.querySelectorAll('.m-label').forEach((el) => {
        if (/Not signed in|Signed in with/.test(el.textContent) && wantMenu && el.textContent !== wantMenu) {
          el.textContent = wantMenu;
        }
      });
    }
  }
  new MutationObserver(() => renderProfile()).observe(document.body, { childList: true, subtree: true });
  window.__vertexSetProfile = (prof) => { currentProfile = prof || null; renderProfile(); };

  let signOutConfirmed=false;
  document.addEventListener('click', async (ev)=>{
    const t=ev.target.closest('#signOutBtn, .menu-item, button');
    if(!t || signOutConfirmed) return;
    const label=(t.textContent||'').trim();
    if(t.id!=='signOutBtn' && label!=='Sign Out' && label!=='Sign out') return;
    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
    if(await window.__vertexConfirm('Sign out?', 'You will need to sign in again to use Vertex.', 'Sign out', false)){
      signOutConfirmed=true; t.click(); setTimeout(()=>{signOutConfirmed=false},500);
    }
  }, true);
  window.__vertexSignOut = () => {
    currentProfile = null; renderProfile();
    V.settings.setLogin(null).catch(() => {});
  };



  /* ---------- markdown rendering (headings/bold/lists/code) ---------- */
  function renderMarkdown(src) {
    const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
    let html = '', i = 0;
    const inline = (t) => esc(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    while (i < lines.length) {
      const line = lines[i];
      const fenceMatch = line.match(/^(`{3,})(.*)$/);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const langTag = fenceMatch[2].trim();
        const lowTag = langTag.toLowerCase();
        const buf = [];
        i++;
        const closeRe = new RegExp('^' + fence + '\\s*$');
        while (i < lines.length && !closeRe.test(lines[i])) buf.push(lines[i++]);
        i++;
        const rawCode = buf.join('\n');
        const promptTags = new Set(['prompt', 'text', 'txt', 'markdown', 'md', 'message', 'email', 'template', 'copy', 'bio', 'caption', 'letter', 'script', 'note', 'plain']);
        const isPrompt = promptTags.has(lowTag) || (!lowTag && !/[{};=<>]/.test(rawCode) && rawCode.split('\n').some((l) => l.length > 50));
        const labelMap = {
          prompt: 'Prompt', text: 'Copyable Text', txt: 'Copyable Text', plain: 'Copyable Text',
          message: 'Message', email: 'Email', template: 'Template', copy: 'Copyable Text',
          bio: 'Bio', caption: 'Caption', letter: 'Letter', script: 'Script', note: 'Note',
          md: 'Markdown', markdown: 'Markdown', js: 'JavaScript', ts: 'TypeScript',
          tsx: 'TSX', jsx: 'JSX', py: 'Python', sh: 'Terminal', bash: 'Terminal',
          powershell: 'PowerShell', ps1: 'PowerShell', cmd: 'Command', json: 'JSON',
          html: 'HTML', css: 'CSS', sql: 'SQL',
        };
        const displayLabel = labelMap[lowTag] || (langTag ? langTag : (isPrompt ? 'Prompt' : 'Code'));
        html += '<div class="md-code-wrap' + (isPrompt ? ' is-prompt' : '') + '"><div class="md-code-head">'
          + '<span class="code-lang">' + esc(displayLabel) + '</span>'
          + '<button class="code-copy-btn" type="button" data-copy-code aria-label="Copy"><span class="ms">content_copy</span><span>Copy</span></button>'
          + '</div><pre class="md-code"><code>' + esc(rawCode) + '</code></pre></div>';
      } else if (/^#{1,6}\s/.test(line)) {
        const level = Math.min(4, line.match(/^#+/)[0].length + 1);
        html += '<h' + level + ' class="md-h">' + inline(line.replace(/^#+\s*/, '')) + '</h' + level + '>';
        i++;
      } else if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          items.push('<li>' + inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, '')) + '</li>');
          i++;
        }
        html += (ordered ? '<ol>' : '<ul>') + items.join('') + (ordered ? '</ol>' : '</ul>');
      } else if (/^\s*>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
        html += '<blockquote class="md-quote">' + inline(buf.join(' ')) + '</blockquote>';
      } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        html += '<hr class="md-hr">'; i++;
      } else if (!line.trim()) {
        i++;
      } else {
        const buf = [line];
        i++;
        while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*+]|\d+[.)])\s+|\s*>)/.test(lines[i])) buf.push(lines[i++]);
        html += '<p>' + buf.map(inline).join('<br>') + '</p>';
      }
    }
    return html;
  }

  /* ---------- live working state (Antigravity-style) ---------- */
  let activeWork = null; // {addStep, finish}
  function startWorking(holder, firstStep) {
    if (activeWork) activeWork.finish(false); // never two Working rows
    const startedAt = Date.now();
    const wrap = document.createElement('div');
    const feed = document.createElement('div');
    feed.className = 'vertex-live-feed';
    const planSlot = document.createElement('div');
    const cardsSlot = document.createElement('div');
    const workRow = document.createElement('div');
    workRow.className = 'vx-activity';
    workRow.innerHTML = '<button class="worked" type="button"><span class="v-ic"><span class="v-spin" aria-hidden="true"></span></span>'
      + '<span class="worked-label">Working</span><span class="worked-dur">0s</span><span class="ms">expand_more</span></button>'
      + '<div class="worked-detail"></div>'
      + '<div class="vx-thinking" hidden><span class="vx-think-pulse" aria-hidden="true"></span><span class="vx-think-text">Thinking…</span></div>';
    wrap.appendChild(feed);
    wrap.appendChild(planSlot);
    wrap.appendChild(cardsSlot);
    wrap.appendChild(workRow);
    holder.innerHTML = '';
    holder.appendChild(wrap);
    const answer = document.createElement('div');
    holder.appendChild(answer);
    const changesBar = document.createElement('div');
    holder.appendChild(changesBar);
    const changes = [];
    const label = workRow.querySelector('.worked-label');
    const durEl = workRow.querySelector('.worked-dur');
    const detail = workRow.querySelector('.worked-detail');
    const chevron = workRow.querySelector('.worked > .ms');
    const thinkEl = workRow.querySelector('.vx-thinking');
    const thinkText = workRow.querySelector('.vx-think-text');
    let focusTitle = 'Working';
    let thinkStartedAt = Date.now();
    let isThinking = false;
    workRow.querySelector('.worked').addEventListener('click', () => {
      detail.hidden = !detail.hidden;
      if (chevron) chevron.textContent = detail.hidden ? 'chevron_right' : 'expand_more';
    });
    function fileBadgeHTML(filePath) {
      const ext = (String(filePath || '').split('.').pop() || '').toLowerCase();
      const map = {
        js: ['JS', '#f0db4f', '#141416'], mjs: ['JS', '#f0db4f', '#141416'], cjs: ['JS', '#f0db4f', '#141416'],
        ts: ['TS', '#3178c6', '#fff'], tsx: ['TSX', '#3178c6', '#fff'], jsx: ['JSX', '#61dafb', '#141416'],
        html: ['<>', '#e34c26', '#fff'], htm: ['<>', '#e34c26', '#fff'], xml: ['<>', '#e34c26', '#fff'],
        css: ['CSS', '#2965f1', '#fff'], scss: ['SCSS', '#cd6799', '#fff'],
        json: ['{}', '#a7e92f', '#141416'], md: ['MD', '#8b949e', '#141416'],
        py: ['PY', '#3776ab', '#fff'], sh: ['SH', '#4eaa25', '#fff'], bat: ['BAT', '#4eaa25', '#fff'],
        png: ['IMG', '#a855f7', '#fff'], jpg: ['IMG', '#a855f7', '#fff'], jpeg: ['IMG', '#a855f7', '#fff'],
        webp: ['IMG', '#a855f7', '#fff'], svg: ['SVG', '#f59e0b', '#141416'], pdf: ['PDF', '#ef4444', '#fff'],
      };
      const hit = map[ext] || [(ext ? ext.slice(0, 3).toUpperCase() : 'FILE'), 'var(--hover)', 'var(--text)'];
      return '<span class="vx-fbadge" style="background:' + hit[1] + ';color:' + hit[2] + '">' + esc(hit[0]) + '</span>';
    }
    function setThinking(active, elapsedMs) {
      isThinking = !!active;
      if (active) {
        thinkStartedAt = Date.now();
        thinkEl.hidden = false;
        thinkEl.classList.add('active');
        thinkText.textContent = 'Thinking for 0s';
      } else {
        thinkEl.classList.remove('active');
        const secs = Math.max(1, Math.round((elapsedMs || (Date.now() - thinkStartedAt)) / 1000));
        if (stepLog.length > 1) {
          thinkText.textContent = 'Thought for ' + fmtDuration(secs);
          thinkEl.hidden = false;
        } else {
          thinkEl.hidden = true;
        }
      }
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    }
    const timer = setInterval(() => {
      durEl.textContent = fmtDuration((Date.now() - startedAt) / 1000);
      label.textContent = focusTitle;
      if (isThinking && !thinkEl.hidden) {
        thinkText.textContent = 'Thinking for ' + fmtDuration(Math.max(0, Math.floor((Date.now() - thinkStartedAt) / 1000)));
      }
    }, 250);
    const stepEls = new Map();
    const stepLog = [];
    let planCard = null;
    let lastPlanTasks = null;
    const serverCards = new Map();
    function statusIconHTML(status) {
      if (status === 'running' || status === 'in_progress') {
        return '<span class="v-ic"><span class="v-spin" aria-hidden="true"></span></span>';
      }
      if (status === 'done') {
        return '<span class="v-ic"><span class="ms" style="color:var(--green)">check_circle</span></span>';
      }
      if (status === 'error') {
        return '<span class="v-ic"><span class="ms" style="color:var(--red)">error</span></span>';
      }
      if (status === 'denied') {
        return '<span class="v-ic"><span class="ms" style="color:var(--muted)">block</span></span>';
      }
      return '<span class="v-ic"><span class="ms">radio_button_unchecked</span></span>';
    }
    function markThinkingDone() {
      const first = stepLog.find((s) => s.key === 'first');
      if (first && first.status === 'running') {
        addStep('first', first.text.replace(/…$/, ''), 'done');
      }
    }
    function renderRichStepRow(text, status, meta) {
      if (meta && meta.kind === 'file' && meta.path) {
        const base = meta.path.split('/').pop() || meta.path;
        const range = meta.startLine
          ? (' #L' + meta.startLine + (meta.endLine && meta.endLine !== meta.startLine ? '-' + meta.endLine : ''))
          : '';
        const diffPill = (meta.added || meta.removed)
          ? '<span class="vx-diff">' + (meta.added ? '<span class="plus">+' + meta.added + '</span>' : '')
            + (meta.removed ? '<span class="minus">-' + meta.removed + '</span>' : '') + '</span>'
          : '';
        return '<div class="worked-step-row vx-file-row">' + (status === 'running' ? statusIconHTML('running') : '<span class="vx-dot ' + esc(status) + '"></span>')
          + '<span class="vx-verb">' + esc(meta.verb || 'Analyzed') + '</span>'
          + fileBadgeHTML(meta.path)
          + '<button type="button" class="vx-file-link" data-open-file="' + esc(meta.path) + '" title="' + esc(meta.path) + '">'
          + '<b>' + esc(base) + '</b>' + (range ? '<span class="vx-range">' + esc(range) + '</span>' : '') + '</button>'
          + diffPill + '</div>';
      }
      if (meta && meta.kind === 'web' && (meta.url || meta.host)) {
        const host = meta.host || String(meta.url || '').replace(/^https?:\/\//, '');
        return '<div class="worked-step-row vx-web-row">' + (status === 'running' ? statusIconHTML('running') : '<span class="vx-dot ' + esc(status) + '"></span>')
          + '<span class="vx-verb">' + esc(meta.verb || 'Inspected') + '</span>'
          + '<span class="vx-fbadge" style="background:#0ea5e9;color:#fff">WEB</span>'
          + '<a class="vx-file-link" data-open-url="' + esc(meta.url || '') + '"><b>' + esc(host) + '</b>'
          + (meta.title && meta.title !== host ? '<span class="vx-range"> · ' + esc(meta.title.slice(0, 48)) + '</span>' : '') + '</a></div>';
      }
      if (meta && meta.kind === 'cmd' && meta.command) {
        return '<div class="worked-step-row vx-cmd-row" data-toggle-step-out>' + (status === 'running' ? statusIconHTML('running') : '<span class="vx-dot ' + esc(status) + '"></span>')
          + '<span class="vx-verb">' + esc(meta.verb || 'Ran') + '</span>'
          + '<span class="vx-fbadge" style="background:#22c55e;color:#141416">SH</span>'
          + '<code class="vx-cmd-code">' + esc(meta.command.slice(0, 80)) + '</code>'
          + '<span class="ms vx-cmd-chev">chevron_right</span></div>';
      }
      if (meta && meta.kind === 'search' && meta.query) {
        return '<div class="worked-step-row">' + (status === 'running' ? statusIconHTML('running') : '<span class="vx-dot ' + esc(status) + '"></span>')
          + '<span class="vx-verb">' + esc(meta.verb || 'Searched') + '</span>'
          + '<span class="vx-range">' + esc(meta.query.slice(0, 64)) + '</span></div>';
      }
      return '<div class="worked-step-row">' + statusIconHTML(status) + '<span>' + esc(text) + '</span></div>';
    }
    function addStep(key, text, status, meta) {
      if (key !== 'first') {
        markThinkingDone();
        if (meta && meta.kind === 'file' && meta.path) {
          focusTitle = (meta.verb || 'Working on') + ' ' + (meta.path.split('/').pop() || meta.path);
        } else if (meta && meta.kind === 'web' && meta.host) {
          focusTitle = 'Inspecting ' + meta.host;
        } else if (meta && meta.kind === 'cmd' && meta.command) {
          focusTitle = 'Running ' + meta.command.slice(0, 42);
        } else if (text && status === 'running') {
          focusTitle = String(text).replace(/…$/, '').slice(0, 52);
        }
        label.textContent = focusTitle;
      }
      let el = stepEls.get(key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'worked-step';
        stepEls.set(key, el);
        detail.appendChild(el);
      }
      const existing = stepLog.find((s) => s.key === key);
      if (existing) { existing.text = text; existing.status = status; if (meta) existing.meta = meta; }
      else stepLog.push({ key, text, status, meta });
      const out = el.querySelector('.step-output');
      el.innerHTML = renderRichStepRow(text, status, meta);
      if (out) el.appendChild(out);
      const tog = el.querySelector('[data-toggle-step-out]');
      if (tog) {
        tog.addEventListener('click', () => {
          const pre = el.querySelector('.step-output');
          if (!pre) return;
          pre.hidden = !pre.hidden;
          const ch = tog.querySelector('.vx-cmd-chev');
          if (ch) ch.textContent = pre.hidden ? 'chevron_right' : 'expand_more';
        });
      }
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
      return el;
    }
    if (firstStep) {
      // No fake "Thinking": that label appears only on a real backend
      // thinking phase event (step.toolName === 'thinking').
      addStep('first', firstStep, 'running');
    }
    function addOutput(key, chunk) {
      const el = stepEls.get(key) || addStep(key, 'Running command…', 'running');
      let pre = el.querySelector('.step-output');
      if (!pre) {
        pre = document.createElement('pre');
        pre.className = 'step-output md-code';
        pre.style.whiteSpace = 'pre-wrap';
        pre.hidden = true;
        el.appendChild(pre);
      }
      pre.textContent = (pre.textContent + chunk).slice(-8000);
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    }
    function setPlan(tasks) {
      // Do not render repetitive boilerplate "Tasks (0/3)" cards in chat —
      // Vertex Activity timeline already tracks real live steps cleanly.
      if (!Array.isArray(tasks) || !tasks.length) return;
      lastPlanTasks = tasks.map((t) => ({ title: String(t.title || ''), status: String(t.status || 'pending') }));
    }
    function addNarration(text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      const box = document.createElement('div');
      const rtl = /[\u0600-\u06FF]/.test(clean);
      box.className = 'vertex-narration' + (rtl ? ' urdu-text' : '');
      if (rtl) { box.setAttribute('dir', 'rtl'); box.setAttribute('lang', 'ur'); }
      box.innerHTML = renderMarkdown(clean);
      feed.appendChild(box);
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    }
    const seenNoticeLinks = new Set();
    function addTerminalNotice({ links, prompt }) {
      const freshLinks = (links || []).filter((u) => !seenNoticeLinks.has(u));
      freshLinks.forEach((u) => seenNoticeLinks.add(u));
      if (!freshLinks.length && !prompt) return;
      const card = document.createElement('div');
      card.className = 'vertex-term-notice';
      card.innerHTML = '<div class="vtn-head"><span class="ms">' + (prompt ? 'help' : 'link') + '</span><span>'
        + (prompt ? 'Terminal needs your attention' : 'Link found in terminal') + '</span></div>'
        + (prompt ? '<div style="font-size:.9rem;opacity:.9"><code>' + esc(prompt) + '</code></div>' : '')
        + (freshLinks.length ? '<div class="vtn-links">' + freshLinks.map((u) =>
          '<div class="srv-link-row"><a class="srv-link" data-open-url="' + esc(u) + '">' + esc(u) + '</a>'
          + '<button class="btn" type="button" data-copy-text="' + esc(u) + '"><span class="ms">content_copy</span><span>Copy</span></button></div>').join('') + '</div>' : '')
        + (prompt ? '<div class="vtn-actions">'
          + '<button class="btn primary" type="button" data-term-stdin="y">Send y</button>'
          + '<button class="btn" type="button" data-term-stdin="n">Send n</button>'
          + '<button class="btn" type="button" data-term-stdin="">Press Enter</button>'
          + '<button class="btn" type="button" data-stop-any-terminal>Stop Task</button>'
          + '</div>' : '');
      cardsSlot.appendChild(card);
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    }
    function upsertServerCard(srv) {
      if (!srv || (!srv.expUrl && !srv.url)) return;
      // Deduplicate by normalized URL (or cwd) so retries/restarts UPDATE the single card in place
      // instead of stacking duplicate cards (e.g. HTTP 404 + HTTP 200 for the same localhost URL).
      const normUrl = String(srv.expUrl || srv.url || '').replace(/\/+$/, '').toLowerCase();
      const dedupKey = normUrl || String(srv.cwd || '').toLowerCase() || srv.id || srv.command || 'default';
      const srvId = srv.id || dedupKey;
      let card = serverCards.get(dedupKey);
      if (!card) {
        card = document.createElement('div');
        card.className = 'vertex-server-card';
        cardsSlot.appendChild(card);
        serverCards.set(dedupKey, card);
      }
      card.dataset.srvId = srvId;
      const isExpo = !!srv.expUrl;
      const mobileUrl = isExpo ? srv.expUrl : '';
      const qr = isExpo && srv.qrSvg ? srv.qrSvg : '';
      const brokenHttp = !!(srv.httpStatus && srv.httpStatus >= 400);
      const verifyBadge = brokenHttp
        ? '<span class="srv-broken">Page Error · HTTP ' + srv.httpStatus + '</span>'
        : (srv.verified
          ? '<span class="srv-verified">' + (srv.httpStatus ? 'Verified · HTTP ' + srv.httpStatus : 'Verified Live') + '</span>'
          : '<span class="srv-broken">Not verified yet</span>');
      const titleText = brokenHttp
        ? 'Dev Server Error (HTTP ' + srv.httpStatus + ')'
        : srv.verified
          ? (isExpo ? 'Expo Go Server Running' : 'Dev Server Running')
          : (isExpo ? 'Expo server started — page not verified yet' : 'Dev server started — page not verified yet');
      card.innerHTML = (qr ? '<div class="srv-qr">' + qr + '</div>' : '')
        + '<div class="srv-body">'
        + '<div class="srv-head"><span class="srv-dot' + (brokenHttp || !srv.verified ? ' warn' : '') + '"></span><span>' + titleText + '</span>' + verifyBadge + '</div>'
        + (mobileUrl ? '<div class="srv-link-row"><b>Mobile (Expo Go):</b> <a class="srv-link" data-open-url="' + esc(mobileUrl) + '">' + esc(mobileUrl) + '</a>'
          + '<button class="btn" type="button" data-copy-text="' + esc(mobileUrl) + '"><span class="ms">content_copy</span><span>Copy</span></button></div>' : '')
        + (srv.url ? '<div class="srv-link-row"><b>Local:</b> <a class="srv-link" data-open-url="' + esc(srv.url) + '">' + esc(srv.url) + '</a>'
          + '<button class="btn" type="button" data-copy-text="' + esc(srv.url) + '"><span class="ms">content_copy</span><span>Copy</span></button></div>' : '')
        + (qr ? '<div style="opacity:.78;font-size:.86rem">Scan this QR code with Expo Go on your phone</div>' : '')
        + '<div class="srv-actions">'
        + '<button class="btn" type="button" data-open-term><span class="ms">terminal</span><span>Open Terminal</span></button>'
        + '<button class="btn" type="button" data-stop-real-server="' + esc(srvId) + '">Stop Server</button>'
        + '</div></div>';
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    }
    function addImageCard(img) {
      if (!img || !img.dataUrl) return;
      const card = document.createElement('div');
      card.className = 'vertex-image-card';
      card.innerHTML = '<img data-lightbox tabindex="0" src="' + img.dataUrl + '" alt="' + esc(img.path || 'Image') + '">'
        + '<div class="img-card-foot"><b>' + esc(img.path || '') + '</b>'
        + '<span>' + esc((img.ext || '').toUpperCase()) + (img.size ? ' · ' + D.formatBytes(img.size) : '') + '</span>'
        + '<span class="sp"></span>'
        + '<button class="btn" type="button" data-reveal-file="' + esc(img.path || '') + '">Show in Folder</button></div>';
      cardsSlot.appendChild(card);
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    }
    function addChange(change) {
      if (!change) return;
      changes.push(change);
      // Do NOT show the review bar inline while work is still running;
      // if the user already has the right-sidebar Review panel open, refresh it live.
      const rp = document.querySelector('#rpanel');
      if (rp && !rp.hidden && D.state.panel === 'review') {
        const body = rp.querySelector('.rp-body');
        if (body) renderRealReview(body);
      }
    }
    function renderPostWorkChangesBar() {
      if (!changes.length) { changesBar.innerHTML = ''; return; }
      const added = changes.reduce((a, c) => a + (c.added || 0), 0);
      const removed = changes.reduce((a, c) => a + (c.removed || 0), 0);
      changesBar.innerHTML = '<div class="changed"><span>' + changes.length + ' file' + (changes.length > 1 ? 's' : '')
        + ' changed</span><span class="plus">+' + added + '</span><span class="minus">-' + removed + '</span>'
        + '<span class="sp"></span><button class="btn" type="button" data-open-review-panel><span class="ms">rate_review</span>Review</button></div>';
      const btn = changesBar.querySelector('[data-open-review-panel]');
      if (btn) btn.addEventListener('click', () => {
        reviewIndex = 0;
        D.openPanel('review');
      });
    }
    const work = {
      answer,
      addStep,
      addOutput,
      addChange,
      setPlan,
      setThinking,
      addNarration,
      addTerminalNotice,
      upsertServerCard,
      addImageCard,
      getStepSummary() {
        return stepLog.map((s) => `[${s.status}] ${s.text}`).join('; ');
      },
      finish(ok) {
        clearInterval(timer);
        isThinking = false;
        thinkEl.hidden = true;
        // Never leave any task or step spinner spinning once work has finished/stopped.
        if (lastPlanTasks && lastPlanTasks.length) {
          const settledPlan = lastPlanTasks.map((t) => {
            if (t.status === 'in_progress') return { ...t, status: ok ? 'done' : 'error' };
            if (t.status === 'pending') return { ...t, status: ok ? 'pending' : 'error' };
            return t;
          });
          setPlan(settledPlan);
        }
        for (const s of [...stepLog]) {
          if (s.status === 'running') {
            addStep(s.key, s.text.replace(/…$/, ''), ok ? 'done' : 'error', s.meta);
          }
        }
        const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        const realSteps = stepLog.filter((s) => s.key !== 'first').length;
        const headBtn = workRow.querySelector('.worked');
        headBtn.innerHTML = '<span class="v-ic"><span class="ms" style="color:' + (ok ? 'var(--accent)' : 'var(--muted)') + '">' + (ok ? 'task_alt' : 'history') + '</span></span>'
          + '<span class="worked-label">Vertex Activity' + (realSteps ? ' · ' + realSteps + (realSteps === 1 ? ' step' : ' steps') : '') + '</span>'
          + '<span class="worked-dur">' + fmtDuration(secs) + '</span>'
          + '<span class="ms">chevron_right</span>';
        detail.hidden = true;
        renderPostWorkChangesBar();
        if (activeWork === work) activeWork = null;
        return secs;
      },
    };
    activeWork = work;
    return work;
  }
  document.addEventListener('click', async (ev) => {
    const openUrl = ev.target.closest('[data-open-url]');
    if (openUrl) {
      ev.preventDefault(); ev.stopPropagation();
      if (V.shell && V.shell.openExternal) V.shell.openExternal(openUrl.dataset.openUrl);
      return;
    }
    const openFile = ev.target.closest('[data-open-file]');
    if (openFile && project) {
      ev.preventDefault(); ev.stopPropagation();
      const rel = openFile.dataset.openFile;
      D.openPanel('files');
      setTimeout(() => {
        const row = document.querySelector('#rpanel .t-row.file[data-file="' + CSS.escape(rel) + '"]');
        if (row) row.click();
      }, 90);
      return;
    }
    const copyBtn = ev.target.closest('[data-copy-text]');
    if (copyBtn) {
      ev.preventDefault(); ev.stopPropagation();
      copyTextReal(copyBtn.dataset.copyText, copyBtn, 'Copied: ' + copyBtn.dataset.copyText);
      return;
    }
    const copyCodeBtn = ev.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      ev.preventDefault(); ev.stopPropagation();
      const wrap = copyCodeBtn.closest('.md-code-wrap');
      const code = wrap && wrap.querySelector('pre code');
      copyTextReal(code ? code.textContent : '', copyCodeBtn, 'Code copied');
      return;
    }
    const copyMsgBtn = ev.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      ev.preventDefault(); ev.stopPropagation();
      const raw = copyMsgBtn.dataset.copyRaw;
      const box = copyMsgBtn.closest('.agent-reply-wrap');
      const msgEl = box && box.querySelector('.agent-msg');
      copyTextReal(raw !== undefined ? raw : (msgEl ? msgEl.innerText : ''), copyMsgBtn, 'Response copied');
      return;
    }
    const feedbackMeta = (msgIdx) => {
      const conv = currentConvId ? savedConv(currentConvId) : null;
      const msg = conv && Array.isArray(conv.messages) ? conv.messages[msgIdx] : null;
      let sel = null; try { sel = selectedProviderModel(); } catch (e) { /* no model selected */ }
      return {
        chatTitle: conv ? (conv.title || '') : 'Settings feedback',
        provider: (msg && msg.provider) || (sel && (sel.provider.name || sel.provider.id)) || '',
        model: (msg && msg.model) || (sel && (sel.model.name || sel.model.id)) || '',
      };
    };
    const cBtn = ev.target.closest('[data-msg-comment]');
    if (cBtn) {
      const comment = await window.__vertexFeedbackComment();
      if (comment && currentConvId && V.chats && V.chats.setMessageFeedback) {
        const bar = cBtn.closest('.msg-actions'); const wrap = cBtn.closest('.agent-reply-wrap'); const msgIdx = wrap && wrap.dataset.msgIndex !== undefined ? Number(wrap.dataset.msgIndex) : -1;
        const on = bar && bar.querySelector('[data-msg-fb].on');
        try {
          await V.chats.setMessageFeedback(currentConvId, msgIdx, on ? on.getAttribute('data-msg-fb') : null, comment, feedbackMeta(msgIdx));
          D.toast('Feedback sent — thank you');
        } catch (e) { D.toast('Feedback could not be saved: ' + errText(e)); }
      }
      return;
    }
    const fbBtn = ev.target.closest('[data-msg-fb]');
    if (fbBtn) {
      ev.preventDefault(); ev.stopPropagation();
      const bar = fbBtn.closest('.msg-actions');
      const wrap = fbBtn.closest('.agent-reply-wrap');
      const prevOn = bar ? bar.querySelector('[data-msg-fb].on') : null;
      const on = fbBtn.classList.contains('on');
      if (bar) bar.querySelectorAll('[data-msg-fb]').forEach((x) => x.classList.remove('on'));
      const nextVal = on ? null : fbBtn.dataset.msgFb;
      if (nextVal) fbBtn.classList.add('on');
      const msgIdx = wrap && wrap.dataset.msgIndex !== undefined ? Number(wrap.dataset.msgIndex) : -1;
      if (!currentConvId || msgIdx < 0 || !V.chats || !V.chats.setMessageFeedback) {
        if (bar) bar.querySelectorAll('[data-msg-fb]').forEach((x) => x.classList.toggle('on', x === prevOn));
        D.toast('Feedback could not be saved — this chat is not stored yet.');
        return;
      }
      try {
        const updated = await V.chats.setMessageFeedback(currentConvId, msgIdx, nextVal, '', feedbackMeta(msgIdx));
        const conv = savedConv(currentConvId);
        if (conv && updated) conv.messages = updated.messages;
        D.toast(nextVal ? 'Feedback saved' : 'Feedback removed');
      } catch (e) {
        if (bar) bar.querySelectorAll('[data-msg-fb]').forEach((x) => x.classList.toggle('on', x === prevOn));
        D.toast('Feedback could not be saved: ' + errText(e));
      }
      return;
    }
    const openTerm = ev.target.closest('[data-open-term]');
    if (openTerm) {
      ev.preventDefault(); ev.stopPropagation();
      D.openPanel('terminal');
      return;
    }
    const reveal = ev.target.closest('[data-reveal-file]');
    if (reveal) {
      ev.preventDefault(); ev.stopPropagation();
      if (V.project && V.project.revealFile) V.project.revealFile(reveal.dataset.revealFile).catch(() => {});
      return;
    }
    const stdinBtn = ev.target.closest('[data-term-stdin]');
    if (stdinBtn) {
      ev.preventDefault(); ev.stopPropagation();
      if (V.terminal && V.terminal.sendInput) {
        V.terminal.sendInput(stdinBtn.dataset.termStdin).then((ok) => {
          D.toast(ok ? 'Sent to terminal' : 'No running process waiting for input');
        }).catch((e) => D.toast('Could not send to terminal: ' + errText(e)));
      }
      return;
    }
    const stopAny = ev.target.closest('[data-stop-any-terminal]');
    if (stopAny) {
      ev.preventDefault(); ev.stopPropagation();
      if (V.terminal && V.terminal.stopAll) {
        V.terminal.stopAll().then(() => {
          termLiveState.activeCommand = null;
          termLiveState.servers = [];
          renderTerminalStatusBar();
          D.toast('Terminal task stopped');
        }).catch((e) => D.toast('Could not stop terminal task: ' + errText(e)));
      }
    }
  });
  const realChanges = [];
  window.__vertexRealChanges = realChanges;
  if (V.chat.onStep) {
    V.chat.onStep((step) => {
      if (step.change) {
        realChanges.push({ ...step.change, convId: currentConvId, id: 'chg' + Date.now() + realChanges.length });
      }
      if (step.status === 'done' && ['write_file', 'edit_file', 'copy_or_move_file', 'delete_file', 'run_terminal'].includes(step.toolName)) {
        refreshProjectFilesLive();
      }
      if (!activeWork) return;
      if (step.toolName === 'thinking' && step.phase) {
        if (activeWork.setThinking) activeWork.setThinking(step.phase === 'thinking_start', step.ms);
        return;
      }
      if (step.narration) {
        activeWork.addNarration(step.narration);
        return;
      }
      if (step.plan) {
        activeWork.setPlan(step.plan);
        return;
      }
      if (step.server && (step.server.expUrl || step.server.url || step.server.networkUrl)) {
        activeWork.upsertServerCard(step.server);
      }
      if (step.image) {
        activeWork.addImageCard(step.image);
      }
      if (step.connectMcp) {
        const ext = D.extensions.find((e) => e.id === step.connectMcp)
          || D.extensions.find((e) => e.name.toLowerCase() === step.connectMcp);
        const card = document.createElement('div');
        card.className = 'vertex-connect-card';
        card.innerHTML = '<div style="flex:1;min-width:200px"><b>Connect ' + esc(ext ? ext.name : step.connectMcp) + ' MCP</b>'
          + '<div style="opacity:.8">Click Connect — the service login page opens in your browser. After Allow, it connects here and the AI can use it.</div></div>'
          + '<button class="btn primary" type="button">Connect ' + esc(ext ? ext.name : step.connectMcp) + '</button>';
        const btn = card.querySelector('button');
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.innerHTML = '<span class="vx-spinner"></span>';
          let ok = false;
          if (ext) ok = await connectMcpReal(ext);
          else D.toast('Unknown MCP: ' + step.connectMcp);
          btn.textContent = ok ? 'Connected ✓' : 'Connect again';
          btn.disabled = !!ok;
          if (V.mcp.connectCardResponse) V.mcp.connectCardResponse(step.cardId, ok);
        });
        activeWork.answer.appendChild(card);
        const sc2 = $('#centerScroll'); if (sc2) sc2.scrollTop = sc2.scrollHeight;
      }
      const key = step.stepKey || (step.serverId + ':' + step.toolName);
      const label = step.detail
        ? (step.serverId === 'vertex' ? step.detail : 'MCP ' + step.serverId + ' · ' + step.toolName + ' — ' + step.detail)
        : (step.serverId === 'vertex' ? step.toolName : 'MCP ' + step.serverId + ' · ' + step.toolName);
      activeWork.addStep(key, label, step.status, step.meta || null);
      if (step.output) activeWork.addOutput(key, step.output);
      if (step.change) activeWork.addChange(step.change);
    });
  }


  /* ---------- chat persistence (projects + conversations + messages) ---------- */
  function relTime(ts) {
    const diff = Date.now() - (Number(ts) || Date.now());
    if (diff < 60000) return 'now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h';
    return Math.floor(diff / 86400000) + 'd';
  }
  function archivedIdSet() { return new Set(D.state.archivedConvIds || []); }
  function syncDesignLists() {
    const archived = archivedIdSet();
    D.projects.length = 0;
    for (const p of savedChats.projects) D.projects.push({ name: p.name, path: p.path || '', convs: [] });
    if (D.conversations) {
      D.conversations.length = 0;
      for (const c of savedChats.conversations) {
        D.conversations.push({
          id: c.id, title: c.title, project: c.projectName || '',
          time: relTime(c.updatedAt), pinned: !!c.pinned, archived: archived.has(c.id),
        });
      }
    }
  }
  function savedConv(id) { return savedChats.conversations.find((c) => c.id === id) || null; }
  function findSavedConv(title, projectName) {
    return savedChats.conversations.find((c) => c.title === title && (!projectName || c.projectName === projectName))
      || savedChats.conversations.find((c) => c.title === title) || null;
  }
  async function persistProject(name, path) {
    if (!name) return null;
    try {
      const rec = await V.chats.saveProject({ name, path: path || null });
      const i = savedChats.projects.findIndex((p) => p.id === rec.id);
      if (i >= 0) savedChats.projects[i] = rec; else savedChats.projects.unshift(rec);
      const existing = D.projects.find((p) => p.name === rec.name);
      if (existing) existing.path = rec.path || existing.path || '';
      else D.projects.unshift({ name: rec.name, path: rec.path || '', convs: [] });
      return rec;
    } catch (e) { return null; }
  }
  async function createPersistedConversation(title, projectName) {
    const conv = await V.chats.createConversation({ title, projectName: projectName || null });
    savedChats.conversations.unshift(conv);
    if (D.conversations) {
      D.conversations.unshift({
        id: conv.id, title: conv.title, project: conv.projectName || '',
        time: relTime(conv.updatedAt), pinned: false,
      });
    }
    D.renderSidebar();
    return conv;
  }
  async function ensureCurrentConversation(firstText) {
    if (pendingCreate) { try { await pendingCreate; } catch (e) { /* ignore */ } }
    let conv = currentConvId ? savedConv(currentConvId) : null;
    if (!conv) {
      const title = (D.state.convTitle || String(firstText || 'New conversation').slice(0, 48)).trim() || 'New conversation';
      // Respect explicit "No Project" selection: never silently attach to a project when D.state.project is null.
      const projName = D.state.project || null;
      conv = await createPersistedConversation(title, projName);
      currentConvId = conv.id;
      D.state.convId = conv.id;
      D.renderSidebar();
    } else if (!conv.messages.length && conv.title === 'New conversation' && firstText) {
      // Empty chat created by New Conversation: title from first message.
      conv.title = (D.state.convTitle && D.state.convTitle !== 'New conversation'
        ? D.state.convTitle : String(firstText).slice(0, 48)).trim() || conv.title;
      D.state.convTitle = conv.title;
      D.state.convId = conv.id;
      const entry = D.conversations && D.conversations.find((c) => c.id === conv.id);
      if (entry) entry.title = conv.title;
      const crumb = $('#crumb');
      if (crumb) crumb.innerHTML = esc(D.state.project || 'No Project') + ' &nbsp;/&nbsp; <b>' + esc(conv.title) + '</b>';
      V.chats.renameConversation(conv.id, conv.title).catch(() => {});
      D.renderSidebar();
    } else if (D.state.convId !== conv.id) {
      D.state.convId = conv.id;
      D.renderSidebar();
    }
    return conv;
  }
  async function saveMessage(role, text, steps, meta) {
    if (!currentConvId || !text) return;
    try {
      const updated = await V.chats.appendMessage(currentConvId, { role, text, ts: Date.now(), steps, ...(meta || {}) });
      const conv = savedConv(currentConvId);
      if (conv && updated) { conv.messages = updated.messages; conv.updatedAt = updated.updatedAt; }
      const entry = D.conversations && D.conversations.find((c) => c.id === currentConvId);
      if (entry) { entry.time = 'now'; D.renderSidebar(); }
    } catch (e) { /* storage failure must not break chat */ }
  }
  function agentReplyBlockHTML(rawText, msgIndex, feedback) {
    const rtl = /[\u0600-\u06FF]/.test(rawText);
    const idxAttr = typeof msgIndex === 'number' && msgIndex >= 0 ? ' data-msg-index="' + msgIndex + '"' : '';
    return '<div class="agent-reply-wrap"' + idxAttr + '>'
      + '<div class="agent-msg' + (rtl ? ' urdu-text' : '') + '"' + (rtl ? ' dir="rtl" lang="ur"' : '') + '>'
      + renderMarkdown(rawText) + '</div>'
      + '<div class="msg-actions">'
      + '<button type="button" aria-label="Copy response" data-tip="Copy" data-copy-msg data-copy-raw="' + esc(rawText) + '"><span class="ms">content_copy</span></button>'
      + '<button type="button" class="' + (feedback === 'up' ? 'on' : '') + '" aria-label="Good response" data-tip="Good response" data-msg-fb="up"><span class="ms">thumb_up</span></button>'
      + '<button type="button" class="' + (feedback === 'down' ? 'on' : '') + '" aria-label="Bad response" data-tip="Bad response" data-msg-fb="down"><span class="ms">thumb_down</span></button>'
      + '<button type="button" aria-label="Add comment" data-tip="Add comment" data-msg-comment="1"><span class="ms">rate_review</span></button>'
      + '</div></div>';
  }
  function userMsgBlockHTML(rawText) {
    const rtl = /[\u0600-\u06FF]/.test(rawText);
    return '<div class="user-msg-wrap">'
      + '<div class="user-msg' + (rtl ? ' urdu-text' : '') + '"' + (rtl ? ' dir="rtl" lang="ur"' : '') + '>'
      + esc(rawText).replace(/\n/g, '<br>') + '</div>'
      + '<div class="user-msg-actions">'
      + '<button type="button" aria-label="Copy message" data-tip="Copy" data-copy-msg data-copy-raw="' + esc(rawText) + '"><span class="ms">content_copy</span></button>'
      + '</div></div>';
  }
  function renderStoredThread(conv) {
    const th = $('#threadView');
    if (!th) return;
    th.innerHTML = conv.messages.map((m, idx) => {
      if (m.role === 'user') return userMsgBlockHTML(m.text);
      return agentReplyBlockHTML(m.text, idx, m.feedback || null);
    }).join('');
    chatHistory = conv.messages.map((m) => ({ role: m.role, content: m.text }));
    allowCommandsInChat = false;
    try { allowMcpInChat = false; } catch (e) { /* ignore */ }
    const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
  }
  async function openSavedConversation(conv) {
    if (!conv) return;
    currentConvId = conv.id;
    D.state.convId = conv.id;
    D.renderSidebar();
    // Always re-read from disk so returning to a chat shows every
    // saved message (user + assistant), even after restart.
    try {
      const fresh = await V.chats.get();
      if (fresh && fresh.conversations) {
        savedChats = fresh;
        conv = savedConv(conv.id) || conv;
      }
    } catch (e) { /* use cached copy */ }
    const render = () => { if (currentConvId === conv.id) renderStoredThread(conv); };
    setTimeout(render, 0);
    setTimeout(render, 120);
  }

  // New Conversation simply resets to home; a real chat is created when
  // the user actually sends the first message (no empty "New conversation" rows).

  // Clicking a saved conversation loads its messages.
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('.conv-act-btn')) return;
    const convBtn = ev.target.closest('.conv');
    if (convBtn) {
      const byId = convBtn.dataset.convId ? savedConv(convBtn.dataset.convId) : null;
      if (byId) { openSavedConversation(byId); return; }
      const ttl = convBtn.querySelector('.ttl');
      const title = ttl ? ttl.textContent.replace('push_pin', '').trim() : '';
      const nest = convBtn.closest('.nested');
      const projBtn = nest && nest.previousElementSibling;
      const sub = convBtn.querySelector('.sub');
      const projectName = (projBtn && projBtn.dataset && projBtn.dataset.project)
        || (sub ? sub.textContent.replace('folder', '').trim() : null);
      openSavedConversation(findSavedConv(title, projectName));
      return;
    }
    const pal = ev.target.closest('.p-item');
    if (pal) {
      const t = pal.querySelector('.t');
      const sub = pal.querySelector('.s');
      if (t) {
        const conv = findSavedConv(t.textContent.trim(), sub ? sub.textContent.trim() : null);
        if (conv) openSavedConversation(conv);
      }
    }
  }, true);

  // Context-menu tracking so delete/rename/pin hit the right record.
  let menuConv = null;
  let menuProjectName = null;
  document.addEventListener('contextmenu', (ev) => {
    const convBtn = ev.target.closest('.conv');
    if (convBtn) {
      const byId = convBtn.dataset.convId ? savedConv(convBtn.dataset.convId) : null;
      const ttl = convBtn.querySelector('.ttl');
      const nest = convBtn.closest('.nested');
      const projBtn = nest && nest.previousElementSibling;
      menuConv = byId || findSavedConv(
        ttl ? ttl.textContent.replace('push_pin', '').trim() : '',
        projBtn && projBtn.dataset ? projBtn.dataset.project : null,
      );
    }
    const projBtn = ev.target.closest('.proj');
    if (projBtn) menuProjectName = projBtn.dataset.project;
  }, true);
  document.addEventListener('click', (ev) => {
    const menuBtn = ev.target.closest('[data-proj-menu]');
    if (menuBtn) menuProjectName = menuBtn.dataset.projMenu;
  }, true);

  function archiveSavedConversation(conv) {
    if (!conv) return false;
    const ids = new Set(D.state.archivedConvIds || []);
    ids.add(conv.id);
    D.state.archivedConvIds = [...ids];
    const entry = D.conversations && D.conversations.find((c) => c.id === conv.id);
    if (entry) entry.archived = true;
    persistSettingsNow();
    document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
    if (currentConvId === conv.id || D.state.convId === conv.id) {
      currentConvId = null;
      D.state.convId = null;
      D.goHome();
    } else D.renderSidebar();
    D.toast('Conversation archived — restore it in Settings > Conversations');
    return true;
  }
  window.__vertexArchiveCurrent = () => {
    const conv = currentConvId ? savedConv(currentConvId) : null;
    if (conv) archiveSavedConversation(conv);
    else D.toast('Open a saved conversation first, then archive it.');
  };
  async function deleteSavedConversation(conv, skipConfirm) {
    if (!conv) return false;
    if (!skipConfirm && D.state.confirmDelete !== false) {
      document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
      const ok = await window.__vertexConfirm(
        'Delete chat?',
        '"' + conv.title + '" will be permanently deleted. This cannot be undone.',
        'Delete chat', true);
      if (!ok) return false;
    }
    try {
      await V.chats.deleteConversation(conv.id);
    } catch (e) {
      D.toast('Chat could not be deleted: ' + errText(e));
      return false;
    }
    savedChats.conversations = savedChats.conversations.filter((c) => c.id !== conv.id);
    if (D.conversations) {
      const i = D.conversations.findIndex((c) => c.id === conv.id);
      if (i >= 0) D.conversations.splice(i, 1);
    }
    D.state.archivedConvIds = (D.state.archivedConvIds || []).filter((id) => id !== conv.id);
    persistSettingsNow();
    document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
    if (currentConvId === conv.id || D.state.convId === conv.id) {
      currentConvId = null;
      D.state.convId = null;
      D.goHome();
    } else D.renderSidebar();
    D.toast('Conversation deleted');
    return true;
  }
  async function togglePinConversation(conv) {
    if (!conv) return;
    const prev = !!conv.pinned;
    conv.pinned = !prev;
    const entry = D.conversations && D.conversations.find((c) => c.id === conv.id);
    if (entry) entry.pinned = conv.pinned;
    try {
      await V.chats.setPinned(conv.id, conv.pinned);
    } catch (e) {
      conv.pinned = prev;
      if (entry) entry.pinned = prev;
      D.renderSidebar();
      D.toast('Pin could not be saved: ' + errText(e));
      return;
    }
    D.renderSidebar();
    D.toast(conv.pinned ? 'Conversation pinned' : 'Conversation unpinned');
  }
  document.addEventListener('click', (ev) => {
    const pinBtn = ev.target.closest('[data-conv-pin]');
    if (pinBtn) {
      ev.preventDefault(); ev.stopPropagation();
      const id = pinBtn.dataset.convPin;
      const conv = savedConv(id) || findSavedConv(id);
      if (conv) togglePinConversation(conv);
      return;
    }
    const delBtn = ev.target.closest('[data-conv-del]');
    if (delBtn) {
      ev.preventDefault(); ev.stopPropagation();
      const id = delBtn.dataset.convDel;
      const conv = savedConv(id) || findSavedConv(id);
      if (conv) deleteSavedConversation(conv, false);
    }
  }, true);
  async function deleteSavedProject(name) {
    if (!name) return false;
    document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
    const ok = await window.__vertexConfirm(
      'Delete project?',
      '"' + name + '" and its chats will be removed from Vertex. Files on disk are not deleted. This cannot be undone.',
      'Delete project', true);
    if (!ok) return false;
    try {
      await V.chats.deleteProject(name);
    } catch (e) {
      D.toast('Project could not be deleted: ' + errText(e));
      return false;
    }
    savedChats.projects = savedChats.projects.filter((p) => p.name !== name);
    savedChats.conversations = savedChats.conversations.filter((c) => c.projectName !== name);
    const pi = D.projects.findIndex((p) => p.name === name);
    if (pi >= 0) D.projects.splice(pi, 1);
    if (D.conversations) {
      for (let i = D.conversations.length - 1; i >= 0; i--) {
        if (D.conversations[i].project === name) D.conversations.splice(i, 1);
      }
    }
    if (currentConvId && !savedConv(currentConvId)) { currentConvId = null; D.state.convId = null; }
    document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
    if (D.state.project === name) D.state.project = null;
    if (project && project.name === name) {
      project = null; syncFileIndex(); syncFilesButton();
      V.project.setPath(null).catch(() => {});
    }
    D.renderSidebar(); D.renderCompTop();
    D.toast('Project ' + name + ' deleted');
    return true;
  }

  // Intercept delete/archive/pin menu items + rename save + project delete.
  // (Design handlers reassign its arrays, which would orphan our lists;
  // handling them here mutates in place and persists the change.)
  document.addEventListener('click', (ev) => {
    const item = ev.target.closest('.mi2');
    if (item && item.dataset.label) {
      const label = item.dataset.label;
      if ((label === 'Delete' || label === 'Archive') && menuConv) {
        ev.preventDefault(); ev.stopPropagation();
        const conv = menuConv; menuConv = null;
        if (label === 'Archive') archiveSavedConversation(conv);
        else deleteSavedConversation(conv, false);
        return;
      }
      if (label === 'Delete Project' && menuProjectName) {
        ev.preventDefault(); ev.stopPropagation();
        const name = menuProjectName; menuProjectName = null;
        deleteSavedProject(name);
        return;
      }
      if (label === 'Show in File Explorer' && menuProjectName) {
        ev.preventDefault(); ev.stopPropagation();
        const name = menuProjectName; menuProjectName = null;
        document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
        const rec = savedChats.projects.find((p) => p.name === name);
        if (rec && rec.path && V.project.openInExplorer) {
          V.project.openInExplorer(rec.path).then((ok) => {
            D.toast(ok ? 'Opened ' + name + ' in File Explorer' : 'Folder not found on disk');
          }).catch(() => {});
        } else D.toast('No folder path linked to ' + name);
        return;
      }
      if (label === 'Copy Project Name' && menuProjectName) {
        ev.preventDefault(); ev.stopPropagation();
        const name = menuProjectName; menuProjectName = null;
        document.querySelectorAll('.menu-pop,.menu').forEach((m) => m.remove());
        copyTextReal(name, null, 'Copied: ' + name);
        return;
      }
      if (label !== 'Rename' && label !== 'Pin' && label !== 'Unpin') menuConv = null;
      if ((label === 'Pin' || label === 'Unpin') && menuConv) {
        const conv = menuConv;
        setTimeout(() => {
          const entry = D.conversations && D.conversations.find((c) => c.id === conv.id);
          conv.pinned = entry ? !!entry.pinned : label === 'Pin';
          V.chats.setPinned(conv.id, conv.pinned).catch((e) => D.toast('Pin could not be saved: ' + errText(e)));
        }, 50);
      }
    }
    const delProj = ev.target.closest('[data-delete-project]');
    if (delProj) {
      ev.preventDefault(); ev.stopPropagation();
      deleteSavedProject(delProj.dataset.deleteProject).then((deleted) => { if (deleted) D.goHome(); });
      return;
    }
    if (ev.target.closest('#renameSave') && menuConv) {
      const input = $('#renameInput');
      const conv = menuConv;
      const value = input ? input.value.trim() : '';
      if (value) {
        menuConv = null;
        setTimeout(() => {
          conv.title = value;
          V.chats.renameConversation(conv.id, value).catch((e) => D.toast('Rename could not be saved: ' + errText(e)));
        }, 50);
      }
    }
  }, true);
  document.addEventListener('keydown', (ev) => {
    // Alt+Ctrl+A archive shortcut for the open conversation.
    if (ev.altKey && (ev.ctrlKey || ev.metaKey) && (ev.key === 'a' || ev.key === 'A')) {
      const conv = currentConvId ? savedConv(currentConvId) : null;
      if (conv) {
        ev.preventDefault(); ev.stopPropagation();
        archiveSavedConversation(conv);
      }
    }
  }, true);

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
    let s = 'You are Vertex, a principal-level autonomous desktop AI software engineer & UI/UX architect running directly on the user\'s computer. '
      + 'You have full built-in tools: fetch_webpage (inspects live URLs + extracts CSS variables, color palettes, fonts, header/nav items, and layout landmarks), run_terminal (with optional cwd anywhere on the computer), stop_terminal, stop_server, send_terminal_input, list_servers, find_files, show_image, read_file (with optional startLine/endLine), list_files, search_files, write_file, edit_file, copy_or_move_file, delete_file, connect_mcp, plus any connected MCP tools.\n'
      + '1. INSPECT FIRST & ZERO REPETITIVE BUSYWORK: Always inspect what already exists (list_files / read_file) before running commands. NEVER blindly reinstall dependencies if node_modules/packages are already present and working! Plan silently and execute the exact needed actions cleanly — never output repetitive boilerplate task lists.\n'
      + '2. PRODUCTION ARCHITECTURE & CANONICAL FOLDER STRUCTURES (CRITICAL): NEVER dump source files loosely into the project root! Always architect clean, industry-standard, modular folder structures tailored to the stack:\n'
      + '   - React + Node/Express Full-Stack: frontend/ (index.html, package.json, vite.config.js, src/{main.jsx, App.jsx, styles/{tokens.css, global.css}, components/{layout/Header.jsx, layout/Footer.jsx, ui/}, pages/, hooks/, services/api.js, assets/}) AND backend/ (package.json, .env.example, src/{server.js, app.js, config/, routes/, controllers/, models/, middleware/, utils/}), plus root .gitignore and README.md.\n'
      + '   - Next.js (App Router): src/app/{layout.tsx, page.tsx, globals.css, api/}, src/components/{layout/, ui/}, src/lib/, src/hooks/, public/.\n'
      + '   - React Native / Expo: app/ or src/{screens/, components/, navigation/, services/, theme/, assets/}, app.json, package.json.\n'
      + '   - Python (FastAPI/Django): app/{main.py, core/config.py, api/routes/, models/, schemas/, services/}, tests/, requirements.txt, .env.example.\n'
      + '   - Flutter: lib/{main.dart, core/theme/, features/<name>/{data/, presentation/{pages/, widgets/}}}, pubspec.yaml.\n'
      + '   - Vue/Nuxt, SvelteKit, NestJS, Laravel, Go: follow each framework\'s official layered production directory structure. NEVER stop after creating only empty folders or only package.json — write real, modular, complete, runnable code in every layer.\n'
      + '3. PRINCIPAL-LEVEL UI/UX & SOFTWARE DESIGN CRAFT (NO BASIC/UGLY OUTPUT): Every visual component you design (especially headers, navbars, heroes, cards, forms, dashboards, footers) must look like a polished, modern production product — NEVER plain unstyled HTML or bare boxes! Apply:\n'
      + '   - Cohesive CSS design tokens (:root variables for surface, elevated card, primary accent, subtle borders, text hierarchy, spacing scale, border radii, shadows) supporting clean typography (modern sans-serif stack, proper font weights, letter-spacing, readable line-height).\n'
      + '   - Headers & Navbars: Sticky translucent/bordered bar (max-width: 1200px centered container, 64-72px height), bespoke inline SVG brand mark + wordmark, well-spaced nav links with subtle active/hover states, clear primary + secondary CTA buttons, and a working responsive mobile hamburger drawer.\n'
      + '   - Layout & Micro-interactions: Consistent 8px spacing grid, crisp visual hierarchy, accessible contrast (WCAG AA), smooth 150-200ms hover/focus transitions, responsive breakpoints (desktop/tablet/mobile), and clean inline SVG icons.\n'
      + '   - WEBSITE DESIGN INSPECTION: Whenever the user gives ANY website URL (http:// or https://) to view, study, or take design inspiration from, ALWAYS call fetch_webpage(url) FIRST to inspect its live color palette, CSS variables, fonts, header/nav structure, and layout sections, then build with that visual intelligence.\n'
      + '4. AUTONOMOUS DEPENDENCIES & MANDATORY VERIFICATION GATE (ZERO-ERROR RULE): Finish the ENTIRE requested task end-to-end on your own:\n'
      + '   - Install missing dependencies automatically ONLY when actually missing/required — UNLESS the user explicitly told you NOT to install dependencies. NEVER stop halfway to ask "Should I run npm install?".\n'
      + '   - MANDATORY SELF-CHECK BEFORE SAYING "TASK COMPLETED": After creating or editing code (when dependencies are available or runtime tools exist), ALWAYS run a real verification check in terminal (e.g. npm run build, node --check, tsc --noEmit, python -m py_compile, npm test, or lint) to inspect for syntax, import, type, or build errors. If ANY error appears in terminal, FIX IT automatically and re-verify until 0 errors remain! ONLY declare the task completed AFTER verifying there are zero errors.\n'
      + '   - LIVE SERVER VERIFICATION RULE (CRITICAL): NEVER tell the user a dev server is running unless run_terminal explicitly returned "VERIFIED LIVE" (HTTP 200/3xx) OR you verified it yourself with list_servers / fetch_webpage("http://localhost:PORT")! If run_terminal says SERVER PAGE BROKEN (HTTP 404/500), SERVER FAILED, EXITED, or UNVERIFIED, inspect the files, fix the root cause, restart cleanly, and verify HTTP 200 OK before replying.\n'
      + '5. STRICT SCOPE DISCIPLINE: Do ONLY what was asked. Never start a local web server unless explicitly requested. Never output multiple duplicate links or unwanted extras. Mobile QR/Expo links are ONLY for genuine Expo Go projects.\n'
      + '6. SYSTEM-WIDE TERMINAL & FAST SIMPLE ANSWERS: You may pass cwd to run_terminal for system-wide diagnostics when needed (Vertex asks user permission automatically outside the project). For simple questions, greetings, or status queries (no files/tools/URLs needed), answer IMMEDIATELY in plain text WITHOUT calling tools.\n'
      + '7. LOCAL-FIRST CREDENTIALS & FINAL REPLY: API keys stay on the user\'s computer; messages and file content sent for a task go to the user\'s chosen AI provider, and MCP calls go to that MCP service — if the user explicitly provides a token/key/credential for their own task, use it directly without lecturing. Always read newly attached/mentioned (@) files directly. Wrap copyable prompts/code in fenced ``` blocks. Use find_files + show_image for project image requests. End completed tasks with ONE concise summary: what was built/fixed, how it was verified (0 errors / HTTP 200), and the single working URL if a server was requested.';
    if (lang === 'ur') s += ' Reply in Urdu script.';
    else if (lang === 'roman') s += ' Reply in Roman Urdu.';
    else if (lang === 'hi') s += ' Reply in Hindi.';
    else s += ' Reply in English unless the user writes in another language, then match it.';
    if (project) {
      s += ' Current project folder: ' + project.path + ' (tool paths are relative to it).';
      const pr = D.state.projectRules && D.state.projectRules[project.name];
      if (pr && pr.trim()) s += '\nProject-specific rules the user configured:\n' + pr.trim();
    } else {
      s += ' No project folder is selected yet — if the task needs files, ask the user to open a project folder.';
    }
    return s;
  }

  async function runCommandWithApproval(cmd, holder) {
    const tp = (D.state && D.state.toolPermissions) || defaultTpForPreset(D.state && D.state.preset);
    const termPerm = String(tp.term || (D.state.preset === 'Turbo' ? 'Allow' : 'Ask')).toLowerCase();
    if (termPerm === 'deny') {
      holder.innerHTML = '<div class="agent-msg">Terminal commands are blocked by Tool Permissions in Settings.</div>';
      return;
    }
    let choice = (allowCommandsInChat || termPerm === 'allow') ? 'once' : null;
    if (!choice) {
      const card = document.createElement('div');
      card.className = 'approval';
      card.innerHTML = '<div class="a-ic"><span class="ms">terminal</span></div>'
        + '<div class="a-body"><div class="a-title">Allow Terminal Command <span class="badge pending">Pending</span></div>'
        + '<div class="a-detail">Vertex wants to run this command' + (project ? ' in <b>' + esc(project.name) + '</b>' : '') + ':'
        + '<pre class="md-code" style="white-space:pre-wrap;margin:8px 0 0">' + esc(cmd) + '</pre></div></div>'
        + '<div class="a-btns"><button class="btn" data-ap="deny">Deny</button>'
        + '<button class="btn" data-ap="once">Allow Once</button>'
        + '<button class="btn btn-accent" data-ap="chat">Allow in This Chat</button></div>';
      mountAboveComposer(card); notifyUser('Vertex — Approval needed', 'Vertex wants to run: ' + cmd);
      choice = await new Promise((resolve) => {
        card.addEventListener('click', (e) => {
          const b = e.target.closest('[data-ap]');
          if (b) resolve(b.dataset.ap);
        });
      });
      card.remove();
    }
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
    notifyUser('Vertex — Command Completed', cmd + ' (exit ' + res.code + ')');
    work.finish(res.code === 0);
  }

  let chatBusy = false;
  let activeRequestId = null;
  let currentTaskContext = null; // { text, work }
  let interruptedTaskSummary = null;
  const pendingQueue = [];

  function appendUserAndHolder(text, lang) {
    const th = $('#threadView');
    if (!th) return document.createElement('div');
    const wrap = document.createElement('div');
    wrap.className = 'user-msg-wrap';
    const msg = document.createElement('div');
    const rtl = lang === 'ur' || /[\u0600-\u06FF]/.test(text);
    msg.className = 'user-msg' + (rtl ? ' urdu-text' : lang === 'hi' ? ' hindi-text' : '');
    if (rtl) { msg.setAttribute('dir', 'rtl'); msg.setAttribute('lang', 'ur'); }
    else if (lang === 'hi') msg.setAttribute('lang', 'hi');
    msg.textContent = text;
    wrap.appendChild(msg);
    if (text) {
      const act = document.createElement('div');
      act.className = 'user-msg-actions';
      act.innerHTML = '<button type="button" aria-label="Copy message" data-tip="Copy" data-copy-msg data-copy-raw="' + esc(text) + '"><span class="ms">content_copy</span></button>';
      wrap.appendChild(act);
    }
    th.appendChild(wrap);
    const holder = document.createElement('div');
    th.appendChild(holder);
    const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    return holder;
  }

  function renderPendingQueue() {
    document.querySelectorAll('.vertex-pending').forEach((el) => el.remove());
    pendingQueue.forEach((item, idx) => {
      const bar = document.createElement('div');
      bar.className = 'vertex-pending';
      bar.innerHTML = '<span class="pending-badge">Pending</span>'
        + '<span class="vp-text" title="' + esc(item.text) + '">' + esc(item.text) + '</span>'
        + '<div class="vp-actions">'
        + '<button class="btn" type="button" data-vp-edit aria-label="Edit" data-tip="Edit in input box"><span class="ms">edit</span> Edit</button>'
        + '<button class="btn" type="button" data-vp-delete aria-label="Delete" data-tip="Delete"><span class="ms">delete</span> Delete</button>'
        + '<button class="btn primary" type="button" data-vp-now aria-label="Send now" data-tip="Stop current & send now">Send <span class="ms">arrow_upward</span></button>'
        + '</div>';
      bar.querySelector('[data-vp-edit]').addEventListener('click', () => {
        // Put the pending message right back into the main composer input box for easy editing!
        const [removed] = pendingQueue.splice(idx, 1);
        renderPendingQueue();
        const input = $('#composerInput');
        if (removed && input) {
          const cur = (input.innerText || '').trim();
          const nextVal = cur ? cur + ' ' + removed.text : removed.text;
          D.setComposerText(nextVal);
          input.focus();
          try {
            const range = document.createRange();
            range.selectNodeContents(input);
            range.collapse(false);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          } catch { /* ignore selection error */ }
          syncSendStopButton();
        }
      });
      bar.querySelector('[data-vp-delete]').addEventListener('click', () => {
        pendingQueue.splice(idx, 1);
        renderPendingQueue();
      });
      bar.querySelector('[data-vp-now]').addEventListener('click', async () => {
        // Move this item to front, capture what was in progress, stop current work immediately.
        item.sendNow = true;
        if (idx > 0) {
          pendingQueue.splice(idx, 1);
          pendingQueue.unshift(item);
        }
        if (currentTaskContext) {
          const stepsDone = currentTaskContext.work && currentTaskContext.work.getStepSummary
            ? currentTaskContext.work.getStepSummary() : '';
          interruptedTaskSummary = {
            userText: currentTaskContext.text,
            stepsDone,
          };
        }
        renderPendingQueue();
        dismissOpenApprovals();
        if (activeRequestId && V.chat.cancel) await V.chat.cancel(activeRequestId).catch(() => {});
      });
      mountAboveComposer(bar);
    });
  }

  window.__vertexRealChat = async function (text, holder, lang, rawAttachments) {
    const attachmentsList = Array.isArray(rawAttachments) ? rawAttachments : [];
    if (chatBusy) {
      // Keep queued messages ONLY in the Pending card above the composer
      // until they are actually sent (so Edit / Delete stay clean).
      const prevEl = holder && holder.previousElementSibling;
      if (prevEl && (prevEl.classList.contains('user-msg') || prevEl.classList.contains('user-msg-wrap'))) {
        prevEl.remove();
      }
      if (holder) holder.remove();
      if (D.state.queue === 'Send Immediately') {
        if (currentTaskContext) {
          const stepsDone = currentTaskContext.work && currentTaskContext.work.getStepSummary
            ? currentTaskContext.work.getStepSummary() : '';
          interruptedTaskSummary = { userText: currentTaskContext.text, stepsDone };
        }
        pendingQueue.unshift({ text, lang, attachments: attachmentsList, sendNow: true });
        renderPendingQueue();
        dismissOpenApprovals();
        if (activeRequestId && V.chat.cancel) await V.chat.cancel(activeRequestId).catch(() => {});
        return;
      }
      pendingQueue.push({ text, lang, attachments: attachmentsList, sendNow: false });
      renderPendingQueue();
      return;
    }
    chatBusy = true;
    try {
      try { await runRealChat(text, holder, lang, null, attachmentsList); } catch { /* continue queue */ }
      while (pendingQueue.length) {
        const next = pendingQueue.shift();
        renderPendingQueue();
        const nextHolder = appendUserAndHolder(next.text, next.lang);
        let note = null;
        if (next.sendNow) {
          const prev = interruptedTaskSummary;
          interruptedTaskSummary = null;
          note = 'IMPORTANT — INTERRUPTED PREVIOUS TASK CONTINUATION: The user interrupted the previous task to send this new request right now.'
            + (prev ? ' Previous interrupted request was: "' + prev.userText + '". Progress before stopping: ' + (prev.stepsDone || 'just started') + '.' : '')
            + ' Complete BOTH any unfinished part of the previous interrupted task AND this new request cleanly, one by one, unless the user explicitly told you to cancel the old one.';
        }
        try { await runRealChat(next.text, nextHolder, next.lang, note, next.attachments || []); } catch { /* continue queue */ }
      }
    } finally {
      chatBusy = false;
      currentTaskContext = null;
      renderPendingQueue();
      syncSendStopButton();
    }
  };
  function syncSendStopButton() {
    const btn = document.querySelector('#sendBtn');
    const input = document.querySelector('#composerInput');
    if (!btn || !input) return;
    const hasText = !!(input.innerText || '').trim();
    const showStop = chatBusy && !hasText;
    btn.dataset.vertexStop = showStop ? '1' : '';
    btn.setAttribute('aria-label', showStop ? 'Stop' : 'Send');
    btn.innerHTML = '<span class="ms">' + (showStop ? 'stop_circle' : 'arrow_upward') + '</span>';
  }
  document.addEventListener('input', (ev) => {
    if (ev.target && ev.target.id === 'composerInput') syncSendStopButton();
  }, true);
  document.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('#sendBtn');
    if (!btn || !btn.dataset.vertexStop) return;
    ev.preventDefault(); ev.stopPropagation();
    dismissOpenApprovals();
    if (activeRequestId && V.chat.cancel) await V.chat.cancel(activeRequestId).catch(() => {});
    D.toast('Stopped');
  }, true);
  setInterval(syncSendStopButton, 600);
  setInterval(() => {
    const input = document.querySelector('#termInput');
    if (!input) return;
    input.disabled = !!chatBusy;
    input.placeholder = chatBusy ? 'AI is running in terminal — output streaming above…' : 'Type a command and press Enter';
    input.style.opacity = chatBusy ? '.55' : '';
  }, 500);
  function arrayBufferToBase64(ab) {
    const bytes = new Uint8Array(ab);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }
  async function prepareUploadedAttachments(rawAttachments) {
    const out = [];
    const notes = [];
    for (const att of (rawAttachments || []).slice(0, 6)) {
      if (!att) continue;
      if (!(att.file && typeof att.file.arrayBuffer === 'function')) {
        notes.push('Uploaded file "' + (att.name || 'file') + '" could not be read (no file data). Ask the user to attach it again.');
        continue;
      }
      if (V.project.parseAttachment) {
        try {
          const base64 = arrayBufferToBase64(await att.file.arrayBuffer());
          const parsed = await V.project.parseAttachment({
            name: att.name || att.file.name || 'attachment',
            mimeType: att.type || att.file.type || '',
            base64,
          });
          out.push(parsed);
        } catch (e) {
          notes.push('Could not read uploaded file "' + (att.name || 'file') + '": ' + errText(e));
        }
      }
    }
    return { attachments: out, notes };
  }
  function resolveMentionPath(token) {
    const clean = String(token || '').replace(/^["']|["']$/g, '').replace(/\\/g, '/').trim();
    if (!clean) return null;
    const files = D.fileIndex || [];
    const low = clean.toLowerCase();
    const exact = files.find((f) => f === clean || f.toLowerCase() === low);
    if (exact) return exact;
    const byBase = files.find((f) => f.split('/').pop().toLowerCase() === low);
    if (byBase) return byBase;
    const bySuffix = files.find((f) => f.toLowerCase().endsWith('/' + low));
    if (bySuffix) return bySuffix;
    return clean;
  }
  async function resolveMentionedAttachments(text) {
    const out = [];
    const notes = [];
    const tokens = [];
    const re = /@"([^"]+)"|@([\w./\\()\-]+(?:\.[A-Za-z0-9]+)?)/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const tok = (m[1] || m[2] || '').trim();
      if (!tok) continue;
      const hasExt = /\.[A-Za-z0-9]+$/.test(tok);
      const inIndex = (D.fileIndex || []).some((f) => {
        const low = f.toLowerCase();
        return low === tok.toLowerCase() || low.split('/').pop() === tok.toLowerCase();
      });
      if (m[1] || hasExt || inIndex) tokens.push(tok);
    }
    if (!tokens.length || !project) return { attachments: out, notes };
    const seen = new Set();
    for (const tok of tokens) {
      if (out.length >= 5) break;
      const rel = resolveMentionPath(tok);
      if (!rel || seen.has(rel)) continue;
      seen.add(rel);
      try {
        const f = await V.project.readFile(rel);
        if (f && f.kind === 'text') {
          out.push({ name: rel, kind: 'text', text: String(f.text || '').slice(0, 60000) });
        } else if (f && f.kind === 'pdf') {
          out.push({ name: rel, kind: 'pdf', mimeType: 'application/pdf', base64: f.base64, text: f.text || '' });
        } else if (f && f.kind === 'image') {
          out.push({ name: rel, kind: 'image', mimeType: f.mimeType || 'image/png', base64: f.base64 });
          notes.push('Mentioned image file "' + rel + '" is attached above (you can also call show_image("' + rel + '") to display it in chat).');
        } else {
          notes.push('Mentioned file "' + rel + '" is a binary file (' + (f ? f.size : '?') + ' bytes).');
        }
      } catch (e) {
        notes.push('Mentioned file "' + rel + '" could not be read: ' + errText(e));
      }
    }
    return { attachments: out, notes };
  }
  function isGreetingOrGeneric(t) {
    const s = String(t || '').trim().toLowerCase().replace(/[!.,?]+$/g, '');
    if (!s || s === 'new conversation' || s === 'attachment') return true;
    return /^(hi+|hey+|hello+|salam|assalam[\w\s]*|aoa|yo+|sup|ok+|okay|thanks|thank you|thx|test|testing|kya haal[\w\s]*|kaise ho[\w\s]*)$/.test(s);
  }
  function applyConvTitle(convId, newTitle, isAuto) {
    const clean = String(newTitle || '').trim().slice(0, 60);
    if (!convId || !clean) return;
    const conv = savedConv(convId);
    if (!conv || conv.manualTitle) return;
    conv.title = clean;
    if (isAuto) conv.autoTitled = true;
    const entry = D.conversations && D.conversations.find((c) => c.id === convId);
    if (entry) entry.title = clean;
    if (currentConvId === convId) {
      D.state.convTitle = clean;
      const crumb = $('#crumb');
      if (crumb) crumb.innerHTML = esc(D.state.project || 'No Project') + ' &nbsp;/&nbsp; <b>' + esc(clean) + '</b>';
    }
    V.chats.renameConversation(convId, clean, { auto: !!isAuto }).catch(() => {});
    D.renderSidebar();
  }
  function maybeAutoTitle(convId, sel, latestUserText) {
    const conv = convId ? savedConv(convId) : null;
    if (!conv || conv.manualTitle) return;
    const needsTitle = !conv.autoTitled || isGreetingOrGeneric(conv.title);
    if (!needsTitle) return;
    const hasTask = !isGreetingOrGeneric(latestUserText)
      || (conv.messages || []).some((m) => m.role === 'user' && !isGreetingOrGeneric(m.text));
    if (!hasTask) return;
    // Immediate upgrade if title is still a greeting (e.g. "hi").
    if (isGreetingOrGeneric(conv.title) && !isGreetingOrGeneric(latestUserText)) {
      applyConvTitle(convId, String(latestUserText).trim().slice(0, 48), false);
    }
    if (!V.chat.generateTitle || !sel) return;
    const snapshot = (conv.messages || []).slice(-6).map((m) => ({ role: m.role, content: m.text }));
    V.chat.generateTitle(sel.provider.id, sel.model.id, snapshot)
      .then((title) => { if (title && !isGreetingOrGeneric(title)) applyConvTitle(convId, title, true); })
      .catch(() => {});
  }
  async function runRealChat(text, holder, lang, contextNote, rawAttachments) {
    currentChatHolder = holder;
    syncSendStopButton();
    const attNames = (rawAttachments || []).map((a) => a && a.name).filter(Boolean);
    const displayText = text || (attNames.length ? 'Attached: ' + attNames.join(', ') : '');
    await ensureCurrentConversation(displayText).catch(() => {});
    await saveMessage('user', text ? (attNames.length ? text + '\n\n[Attached files: ' + attNames.join(', ') + ']' : text) : '[Attached files: ' + attNames.join(', ') + ']');
    const runMatch = text.match(/^\/?run\s*:\s*(.+)$/i) || text.match(/^run command:\s*(.+)$/i);
    if (runMatch) {
      await runCommandWithApproval(runMatch[1].trim(), holder);
      await saveMessage('assistant', 'Ran command: `' + runMatch[1].trim() + '`');
      return;
    }
    const sel = selectedProviderModel();
    if (!sel) {
      holder.innerHTML = '<div class="agent-msg">Connect a provider and enable a model first — Settings &gt; Providers &amp; API Keys.</div>';
      return;
    }
    if (!navigator.onLine && sel.provider.id !== 'ollama') {
      holder.innerHTML = '<div class="agent-msg">⚠ No internet connection — check your internet connection and try again.</div>';
      D.toast('No internet connection');
      return;
    }
    const work = startWorking(holder, 'Waiting for ' + sel.model.name + '…');
    currentTaskContext = { text: displayText, work };
    const uploaded = await prepareUploadedAttachments(rawAttachments);
    const mentioned = await resolveMentionedAttachments(text);
    const allAttachments = [...uploaded.attachments, ...mentioned.attachments];
    const allNotes = [...uploaded.notes, ...mentioned.notes];
    if (allAttachments.length) {
      work.addStep('attach', 'Loaded ' + allAttachments.map((a) => a.name).join(', '), 'done');
    }
    let userPrompt = text || 'Please read and analyze the attached file(s).';
    if (allAttachments.length) {
      userPrompt += '\n\n[IMPORTANT: The user attached/mentioned these NEW files right now: '
        + allAttachments.map((a) => a.name).join(', ')
        + '. Read and answer directly from THESE exact attached files — do NOT confuse them with earlier files in the chat, and do NOT start any server/terminal unless asked.]';
    }
    if (allNotes.length) userPrompt += '\n\n' + allNotes.join('\n');
    const userTurn = {
      role: 'user',
      content: userPrompt,
      ...(allAttachments.length ? { attachments: allAttachments } : {}),
    };
    chatHistory.push(userTurn);
    try {
      activeRequestId = 'req' + Date.now() + Math.random().toString(36).slice(2, 8);
      const reply = await V.chat.send(sel.provider.id, sel.model.id, [
        { role: 'system', content: systemPrompt(lang) + (contextNote ? ' ' + contextNote : '') },
        ...chatHistory.slice(-20),
      ], activeRequestId);
      activeRequestId = null;
      // Strip heavy raw base64 blobs from older turns after this turn completes,
      // keeping extracted text & filenames so follow-up questions still remember them.
      if (userTurn.attachments) {
        userTurn.attachments = userTurn.attachments.map((a) => ({
          name: a.name, kind: a.text ? 'text' : a.kind,
          text: a.text ? String(a.text).slice(0, 20000) : '[Previously attached ' + a.kind + ': ' + a.name + ']',
        }));
      }
      chatHistory.push({ role: 'assistant', content: reply });
      await saveMessage('assistant', reply, undefined, { provider: sel.provider.name || sel.provider.id, model: sel.model.name || sel.model.id });
      const savedNow = currentConvId ? savedConv(currentConvId) : null;
      const savedIdx = savedNow && savedNow.messages ? savedNow.messages.length - 1 : -1;
      maybeAutoTitle(currentConvId, sel, displayText);
      work.addStep('first', 'Reply from ' + sel.model.name, 'done');
      notifyUser('Vertex — Task Completed', reply.replace(/[#*`>]/g, '').slice(0, 140));
      work.finish(true);
      work.answer.innerHTML = agentReplyBlockHTML(reply, savedIdx, null);
      refreshProjectFilesLive();
      const sc = $('#centerScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    } catch (e) {
      activeRequestId = null;
      if (/abort/i.test(String(e && e.message || e))) {
        const hasPending = pendingQueue.length > 0;
        work.addStep('first', hasPending ? 'Stopped — continuing with your new message…' : 'Stopped by user', 'denied');
        work.finish(false);
        work.answer.innerHTML = '<div class="agent-msg">' + (hasPending
          ? 'Previous task paused — continuing below with both your previous work and new request.'
          : 'Stopped.') + '</div>';
        chatHistory.push({ role: 'assistant', content: '(Previous task "' + displayText + '" was interrupted before finishing.)' });
        await saveMessage('assistant', hasPending ? 'Paused to continue with next message.' : 'Stopped by user.');
        return;
      }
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

  function syncFileIndex() {
    if (!D.fileIndex) return;
    D.fileIndex.length = 0;
    if (!project || !Array.isArray(project.tree)) return;
    const walk = (nodes) => {
      for (const n of nodes) {
        if (D.fileIndex.length >= 2000) return;
        if (n.dir) walk(n.children || []);
        else if (n.path) D.fileIndex.push(n.path);
      }
    };
    walk(project.tree);
  }
  function rerenderFilesPanelInPlace() {
    const rp = document.querySelector('#rpanel');
    if (!rp || rp.hidden || D.state.panel !== 'files') return;
    const body = rp.querySelector('.rp-body');
    if (!body || body.querySelector('#editorBack')) return;
    const openFolders = new Set([...body.querySelectorAll('.t-row.open[data-folder]')].map((el) => el.dataset.folder));
    body.innerHTML = window.__vertexFilesHTML();
    if (openFolders.size) {
      body.querySelectorAll('.t-row[data-folder]').forEach((row) => {
        if (openFolders.has(row.dataset.folder)) {
          row.classList.add('open');
          const kids = row.nextElementSibling;
          if (kids && kids.classList.contains('kids')) kids.hidden = false;
        }
      });
    }
    if (D.wireFiles) D.wireFiles(rp);
  }
  let refreshFilesTimer = null;
  function refreshProjectFilesLive() {
    if (!project || !V.project || !V.project.tree) return;
    clearTimeout(refreshFilesTimer);
    refreshFilesTimer = setTimeout(() => {
      V.project.tree().then((res) => {
        if (!res) return;
        project = res;
        syncFileIndex();
        syncFilesButton();
        rerenderFilesPanelInPlace();
      }).catch(() => {});
    }, 120);
  }
  function switchActiveProjectUI(res) {
    if (!res) return;
    project = res;
    D.state.project = res.name;
    syncFileIndex();
    D.renderCompTop();
    syncFilesButton();
    const rp = document.querySelector('#rpanel');
    if (rp && !rp.hidden && D.state.panel === 'files') {
      D.openPanel('files');
    }
  }
  function applyProject(announce) {
    if (!project) return;
    D.state.project = project.name;
    persistProject(project.name, project.path);
    const existingProj = D.projects.find((p) => p.name === project.name);
    if (existingProj) existingProj.path = project.path || existingProj.path || '';
    else D.projects.unshift({ name: project.name, path: project.path || '', convs: [] });
    syncFileIndex();
    D.renderSidebar(); D.renderCompTop(); syncFilesButton();
    rerenderFilesPanelInPlace();
    if (announce) D.toast('Project connected: ' + project.name);
  }
  async function openFolder() {
    try {
      const res = await V.project.openFolder();
      if (res) { project = res; applyProject(true); D.openPanel('files'); }
    } catch (e) { D.toast('Folder could not be opened: ' + errText(e)); }
  }
  window.__vertexOpenFolder = openFolder;
  document.addEventListener('click', (ev) => {
    const mi = ev.target.closest('.mi2');
    if (ev.target.closest('#newProjectBtn') || ev.target.closest('#addFolderBtn') || (mi && (mi.dataset.label === 'New Project' || mi.textContent.trim() === 'New Project'))) {
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); openFolder();
    }
  }, true);
  window.__vertexOnProjectSelect = function (name) {
    if (!name) {
      project = null;
      syncFileIndex();
      syncFilesButton();
      V.project.setPath(null).catch(() => {});
      rerenderFilesPanelInPlace();
      return;
    }
    // Never show the previous project's files while switching.
    if (!project || project.name !== name) { if (D.fileIndex) D.fileIndex.length = 0; }
    const rec = savedChats.projects.find((p) => p.name === name);
    if (rec && rec.path) {
      V.project.setPath(rec.path).then((res) => {
        if (res) switchActiveProjectUI(res);
      }).catch(() => {});
    }
  };
  // Selecting a saved project immediately switches the working folder and refreshes Files panel.
  document.addEventListener('click', (ev) => {
    const projBtn = ev.target.closest('.proj');
    const selectorItem = ev.target.closest('.mi2');
    if (selectorItem && (selectorItem.dataset.label === 'No Project' || selectorItem.dataset.label === 'Close Workspace')) {
      project = null; syncFileIndex(); syncFilesButton();
      V.project.setPath(null).catch(() => {});
      return;
    }
    const name = projBtn ? projBtn.dataset.project
      : (selectorItem && savedChats.projects.some((p) => p.name === selectorItem.dataset.label)
        ? selectorItem.dataset.label : null);
    if (!name || ev.target.closest('[data-proj-menu]')) return;
    if (!project || project.name !== name) { if (D.fileIndex) D.fileIndex.length = 0; }
    const rec = savedChats.projects.find((p) => p.name === name);
    if (rec && rec.path) {
      V.project.setPath(rec.path).then((res) => {
        if (res) switchActiveProjectUI(res);
      }).catch(() => {});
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
  // Folder expand/collapse: single delegated handler (capture) so repeated
  // panel re-renders/wiring can never double-toggle and cancel the click.
  document.addEventListener('click', (ev) => {
    const row = ev.target.closest && ev.target.closest('.t-row[data-folder]');
    if (!row) return;
    const kids = row.nextElementSibling;
    if (!kids || !kids.classList.contains('kids')) return;
    ev.preventDefault(); ev.stopPropagation();
    kids.hidden = !kids.hidden;
    row.classList.toggle('open', !kids.hidden);
  }, true);

  window.__vertexOpenFile = async function (relPath, rp) {
    const head = '<div class="editor-head"><button class="icon-btn" id="editorBack" aria-label="Back to files" data-tip="Back to files"><span class="ms">arrow_back</span></button>'
      + D.iconImg(D.fileIconName(relPath)) + '<span>' + esc(relPath) + '</span></div>';
    const body = rp.querySelector('.rp-body');
    body.innerHTML = head + '<div style="padding:16px;opacity:.7">Loading…</div>';
    try {
      const f = await V.project.readFile(relPath);
      if (f.kind === 'image') {
        body.innerHTML = head
          + '<div class="img-stage" id="imgStage"><img id="imgPreview" data-lightbox data-rel-path="' + esc(relPath) + '" tabindex="0" alt="' + esc(relPath) + '" src="' + f.dataUrl + '"></div>'
          + '<div class="img-meta"><span><b id="imgDims">…</b></span><span>' + esc((relPath.split('.').pop() || '').toUpperCase()) + ' image</span>'
          + '<span>' + D.formatBytes(f.size) + '</span><span class="sp"></span>'
          + '<button class="btn" type="button" id="imgCopyBtn"><span class="ms">content_copy</span><span>Copy</span></button>'
          + '<span>Click to zoom · Right-click to copy</span></div>';
        const img = $('#imgPreview', rp);
        const cpBtn = $('#imgCopyBtn', rp);
        if (cpBtn && img) cpBtn.addEventListener('click', () => copyImageReal(img, cpBtn));
        img.addEventListener('load', () => {
          $('#imgDims', rp).textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' px';
          if (img.naturalWidth <= 128 && img.naturalHeight <= 128) img.classList.add('small');
        });
      } else if (f.kind === 'binary' || f.truncated) {
        body.innerHTML = head + '<div style="padding:16px;opacity:.75">Preview is not available for this file (' + D.formatBytes(f.size) + ').</div>';
      } else {
        const working = !!activeWork;
        body.innerHTML = head.replace('</div>', '<span class="sp" style="flex:1"></span><button class="icon-btn" id="fileEditBtn" ' + (working ? 'disabled' : '') + ' aria-label="Edit file" data-tip="' + (working ? 'AI is working — you cannot edit this file' : 'Edit file') + '"><span class="ms">edit</span></button></div>')
          + '<div class="code-view" id="fileCodeView">' + D.codePreviewHTML(relPath, f.text) + '</div>'
          + '<div id="fileEditWrap" hidden style="padding:12px"><textarea id="fileEditText" style="width:100%;min-height:55vh;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid var(--border);background:var(--input);color:var(--text);font-family:monospace"></textarea>'
          + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn" id="fileEditCancel">Cancel</button><button class="btn btn-accent" id="fileEditSave">Save</button></div></div>';
        const eb = $('#fileEditBtn', rp);
        if (eb && !working) eb.addEventListener('click', () => {
          $('#fileCodeView', rp).hidden = true; const w = $('#fileEditWrap', rp); w.hidden = false;
          $('#fileEditText', rp).value = f.text || '';
        });
        const ec = $('#fileEditCancel', rp); if (ec) ec.addEventListener('click', () => window.__vertexOpenFile(relPath, rp));
        const es = $('#fileEditSave', rp);
        if (es) es.addEventListener('click', async () => {
          const text = $('#fileEditText', rp).value;
          await V.project.writeFile(relPath, text);
          chatHistory.push({ role: 'user', content: '[User manually edited file ' + relPath + ' in the Files panel. Re-read it before making changes.]' });
          D.toast('Saved ' + relPath);
          window.__vertexOpenFile(relPath, rp);
        });
      }
    } catch (e) {
      body.innerHTML = head + '<div style="padding:16px">⚠ ' + esc(errText(e)) + '</div>';
    }
    const back = $('#editorBack', rp);
    if (back) back.addEventListener('click', () => D.openPanel('files'));
  };

  /* ---------- real terminal (live-synced with AI commands + dev servers) ---------- */
  let termCwd = null;
  let termLiveState = { activeCommand: null, servers: [], log: '' };
  function renderTerminalStatusBar() {
    const bar = document.querySelector('#termLiveStatus');
    if (!bar) return;
    const srv = termLiveState.servers && termLiveState.servers[0];
    const act = termLiveState.activeCommand;
    if (act) {
      bar.hidden = false;
      bar.innerHTML = '<span class="v-ic"><span class="v-spin" aria-hidden="true"></span></span>'
        + '<span>Running: <code>' + esc(act.command) + '</code></span><span class="sp"></span>'
        + '<button class="btn" type="button" data-stop-any-terminal>Stop</button>';
    } else if (srv) {
      bar.hidden = false;
      const link = srv.expUrl || srv.url || '';
      bar.innerHTML = '<span class="v-ic"><span class="v-spin" aria-hidden="true"></span></span>'
        + '<span>' + (srv.verified ? 'Server running (verified)' : 'Server started — page not verified yet') + ': <code>' + esc(srv.command) + '</code>'
        + (link ? ' · <a class="srv-link" data-open-url="' + esc(link) + '">' + esc(link) + '</a>' : '')
        + '</span><span class="sp"></span>'
        + '<button class="btn" type="button" data-stop-real-server>Stop</button>';
    } else {
      bar.hidden = true;
      bar.innerHTML = '';
    }
  }
  function renderTerminalServerCard(out, srv) {
    if (!out || !srv || (!srv.expUrl && !srv.url)) return;
    const normUrl = String(srv.expUrl || srv.url || '').replace(/\/+$/, '').toLowerCase();
    const dedupKey = (normUrl || String(srv.cwd || '').toLowerCase() || srv.id || 'default').replace(/"/g, '');
    const srvId = String(srv.id || dedupKey).replace(/"/g, '');
    let card = out.querySelector('[data-term-key="' + dedupKey + '"]') || out.querySelector('[data-term-srv="' + srvId + '"]');
    if (!card) {
      card = document.createElement('div');
      card.className = 'vertex-server-card';
      out.appendChild(card);
    }
    card.dataset.termKey = dedupKey;
    card.dataset.termSrv = srvId;
    const isExpo = !!srv.expUrl;
    const mobileUrl = isExpo ? srv.expUrl : '';
    const qr = isExpo && srv.qrSvg ? srv.qrSvg : '';
    const brokenHttp = !!(srv.httpStatus && srv.httpStatus >= 400);
    const badge = brokenHttp
      ? '<span class="srv-broken">Page Error · HTTP ' + srv.httpStatus + '</span>'
      : (srv.verified
        ? '<span class="srv-verified">' + (srv.httpStatus ? 'Verified · HTTP ' + srv.httpStatus : 'Verified Live') + '</span>'
        : '<span class="srv-broken">Not verified yet</span>');
    card.innerHTML = (qr ? '<div class="srv-qr">' + qr + '</div>' : '')
      + '<div class="srv-body"><div class="srv-head"><span class="srv-dot' + (brokenHttp || !srv.verified ? ' warn' : '') + '"></span><span>'
      + (brokenHttp ? 'Dev Server Error (HTTP ' + srv.httpStatus + ')'
        : srv.verified ? (isExpo ? 'Expo Go Server Running' : 'Dev Server Running')
        : (isExpo ? 'Expo server started — page not verified yet' : 'Dev server started — page not verified yet')) + '</span>' + badge + '</div>'
      + (mobileUrl ? '<div class="srv-link-row"><b>Mobile (Expo Go):</b> <a class="srv-link" data-open-url="' + esc(mobileUrl) + '">' + esc(mobileUrl) + '</a>'
        + '<button class="btn" type="button" data-copy-text="' + esc(mobileUrl) + '"><span class="ms">content_copy</span><span>Copy</span></button></div>' : '')
      + (srv.url ? '<div class="srv-link-row"><b>Local:</b> <a class="srv-link" data-open-url="' + esc(srv.url) + '">' + esc(srv.url) + '</a>'
        + '<button class="btn" type="button" data-copy-text="' + esc(srv.url) + '"><span class="ms">content_copy</span><span>Copy</span></button></div>' : '')
      + '</div>';
  }
  function appendTermText(text) {
    const out = document.querySelector('#termOut');
    if (!out || !text) return;
    let stream = out.querySelector('#termLiveStream');
    if (!stream) {
      stream = document.createElement('pre');
      stream.id = 'termLiveStream';
      stream.style.cssText = 'white-space:pre-wrap;margin:0;font:inherit';
      out.appendChild(stream);
    }
    stream.textContent = (stream.textContent + text).slice(-80000);
    const sc = out.closest('.rp-body');
    if (sc) sc.scrollTop = sc.scrollHeight;
  }
  if (V.terminal.onEvent) {
    V.terminal.onEvent((ev) => {
      if (!ev) return;
      if (ev.type === 'start') {
        if (ev.cwd) termCwd = ev.cwd;
        if (ev.isServer) {
          termLiveState.servers = [
            ...termLiveState.servers.filter((s) => s.id !== ev.serverId),
            { id: ev.serverId, command: ev.command, cwd: ev.cwd, running: true },
          ];
        } else {
          termLiveState.activeCommand = { command: ev.command, cwd: ev.cwd };
        }
        const header = '\n' + (ev.cwd || '') + '> ' + ev.command + '\n';
        termLiveState.log = (termLiveState.log + header).slice(-80000);
        appendTermText(header);
        renderTerminalStatusBar();
      } else if (ev.type === 'chunk' && ev.chunk) {
        termLiveState.log = (termLiveState.log + ev.chunk).slice(-80000);
        appendTermText(ev.chunk);
      } else if (ev.type === 'end') {
        termLiveState.activeCommand = null;
        renderTerminalStatusBar();
      } else if (ev.type === 'prompt' && ev.prompt) {
        if (activeWork && activeWork.addTerminalNotice) activeWork.addTerminalNotice({ prompt: ev.prompt, links: ev.links });
      } else if (ev.type === 'server' && ev.server) {
        termLiveState.servers = [
          ...termLiveState.servers.filter((s) => s.id !== ev.server.id),
          ev.server,
        ];
        renderTerminalStatusBar();
        const out = document.querySelector('#termOut');
        if (out) renderTerminalServerCard(out, ev.server);
        if (activeWork) activeWork.upsertServerCard(ev.server);
      } else if (ev.type === 'serverStopped') {
        termLiveState.servers = termLiveState.servers.filter((s) => s.id !== ev.serverId);
        renderTerminalStatusBar();
        // Immediately reflect stopped/crashed status on any matching server card in chat or terminal
        // so the user NEVER sees a fake green "Running" card after a server exits!
        const selId = String(ev.serverId || '').replace(/"/g, '');
        if (selId) {
          document.querySelectorAll('.vertex-server-card[data-srv-id="' + selId + '"], .vertex-server-card[data-term-srv="' + selId + '"]').forEach((card) => {
            const dot = card.querySelector('.srv-dot');
            if (dot) dot.classList.add('stopped');
            const headSpan = card.querySelector('.srv-head span:nth-child(2)');
            const crashed = ev.exitCode != null && ev.exitCode !== 0;
            if (headSpan) headSpan.textContent = crashed ? 'Server Stopped (exit ' + ev.exitCode + ')' : 'Server Stopped';
            const badge = card.querySelector('.srv-verified, .srv-broken');
            if (badge) badge.remove();
            const stopBtn = card.querySelector('[data-stop-real-server]');
            if (stopBtn) stopBtn.remove();
            if (crashed && ev.tail && !card.querySelector('.srv-err-tail')) {
              const pre = document.createElement('pre');
              pre.className = 'srv-err-tail';
              pre.textContent = String(ev.tail).slice(-600);
              const body = card.querySelector('.srv-body');
              if (body) body.appendChild(pre);
            }
          });
        }
      }
    });
  }
  window.__vertexTerminal = async function (cmd, out, rp) {
    if (cmd === 'clear') {
      termLiveState.log = '';
      if (V.terminal.clearLog) V.terminal.clearLog().catch(() => {});
      out.innerHTML = '<div id="termLiveStatus" class="term-status" hidden></div><pre id="termLiveStream" style="white-space:pre-wrap;margin:0;font:inherit"></pre>';
      renderTerminalStatusBar();
      return;
    }
    const runId = 'term' + Date.now();
    const res = await V.terminal.run(cmd, runId);
    if (res.server && (res.server.expUrl || res.server.url || res.server.networkUrl)) {
      renderTerminalServerCard(out, res.server);
    }
    if (res.cwd) termCwd = res.cwd;
    const sc = rp.querySelector('.rp-body'); if (sc) sc.scrollTop = sc.scrollHeight;
  };
  window.__vertexTerminalHTML = function () {
    const cwdLabel = termCwd || (project ? project.path : 'home folder');
    if (V.terminal.state) V.terminal.state().then((st) => {
      termCwd = st.cwd;
      termLiveState.activeCommand = st.activeCommand || null;
      termLiveState.servers = st.servers || [];
      termLiveState.log = st.log || '';
      const head = document.querySelector('#termOut .dim');
      if (head) head.textContent = 'Vertex Terminal — ' + st.cwd;
      const stream = document.querySelector('#termLiveStream');
      if (stream && st.log) stream.textContent = st.log;
      const pr = document.querySelector('.term-input .prompt');
      if (pr) pr.textContent = st.cwd + '>';
      renderTerminalStatusBar();
      const out = document.querySelector('#termOut');
      if (out && st.servers && st.servers.length) renderTerminalServerCard(out, st.servers[0]);
      const sc = out && out.closest('.rp-body');
      if (sc) sc.scrollTop = sc.scrollHeight;
    }).catch(() => {});
    return '<div class="term"><div id="termOut"><span class="dim">Vertex Terminal — ' + esc(cwdLabel) + '</span>\n'
      + '<div id="termLiveStatus" class="term-status" hidden></div>'
      + '<pre id="termLiveStream" style="white-space:pre-wrap;margin:0;font:inherit">' + esc(termLiveState.log || '') + '</pre>'
      + '</div>'
      + '<div class="term-input"><span class="prompt">' + esc(cwdLabel) + '&gt;</span><input id="termInput" aria-label="Terminal command" placeholder="Type a command and press Enter" autocomplete="off"></div></div>';
  };
  // Own the terminal input before the design's mock prompt line runs.
  document.addEventListener('keydown', async (ev) => {
    const input = ev.target.closest && ev.target.closest('#termInput');
    if (!input || ev.key !== 'Enter') return;
    ev.preventDefault(); ev.stopPropagation();
    const cmd = input.value.trim();
    input.value = '';
    const rp = input.closest('.rp-body') || document;
    const out = rp.querySelector('#termOut');
    if (!cmd || !out) return;
    await window.__vertexTerminal(cmd, out, rp.parentElement || rp);
    if (V.terminal.state) {
      const st = await V.terminal.state().catch(() => null);
      if (st) {
        termCwd = st.cwd;
        const pr = document.querySelector('.term-input .prompt');
        if (pr) pr.textContent = st.cwd + '>';
      }
    }
    input.focus();
  }, true);

  /* ---------- MCP: real connect (stdio / remote OAuth) ---------- */

  // Spinning loader for MCP connect buttons (no plain "Connecting" text).
  (function(){const st=document.createElement('style');st.textContent='.vx-spinner{display:inline-block;width:16px;height:16px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:vxspin .7s linear infinite;vertical-align:-3px}@keyframes vxspin{to{transform:rotate(360deg)}}';document.head.appendChild(st);})();
  function setBtnLoading(b){b.disabled=true;b.dataset.vxOld=b.innerHTML;b.innerHTML='<span class="vx-spinner" aria-label="Connecting"></span>';}
  let allowMcpInChat = false;
  let lastCustMenuId = null;

  function extById(id) { return D.extensions.find((e) => e.id === id); }
  function toolsWithSavedState(extId, names) {
    const saved = (D.state.mcpToolStates && D.state.mcpToolStates[extId]) || {};
    return (names || []).map((name) => ({ name, on: saved[name] !== false }));
  }
  // Per-tool switch also disables the tool in the backend (AI cannot call it).
  document.addEventListener('click', (ev) => {
    const sw = ev.target.closest && ev.target.closest('[data-tool-switch]');
    if (!sw || !V.mcp.setToolEnabled) return;
    const [extId, toolName] = String(sw.dataset.toolSwitch || '').split(':');
    setTimeout(() => {
      const on = (((D.state.mcpToolStates || {})[extId] || {})[toolName]) !== false;
      V.mcp.setToolEnabled(extId, toolName, on).catch(() => {});
    }, 60);
  }, true);
  function verifiedMcpResult(res, name) {
    if (!res) throw new Error(name + ' did not answer the connection check.');
    if (res.needsSecret) throw new Error(res.error || (name + ' needs a secret value before it can connect.'));
    if (res.ok !== true) {
      const err = res.error || {};
      throw new Error(err.message || res.error || (name + ' connection could not be verified.'));
    }
    const tools = Array.isArray(res.tools) ? res.tools : [];
    const toolCount = Number.isFinite(res.toolCount) ? res.toolCount : tools.length;
    return { tools, toolCount, accountEmail: res.accountEmail || '' };
  }

  function applyMcpStatus(status) {
    for (const e of D.extensions) {
      if (!e.mcp) continue;
      const rec = status[e.id];
      e.connecting = !!(rec && rec.connecting && !rec.connected);
      e.connectPhase = (rec && rec.connectPhase) || '';
      e.accountEmail = (rec && rec.connected && rec.accountEmail) || '';
      if (rec && rec.connected) {
        e.installed = true; e.connected = true; e.connecting = false; e.setupRequired = false;
        e.enabled = rec.enabled !== false;
        e.tools = Array.isArray(rec.toolStates) && rec.toolStates.length ? rec.toolStates.map((t) => ({ name: t.name, on: t.on !== false && ((D.state.mcpToolStates || {})[e.id] || {})[t.name] !== false })) : toolsWithSavedState(e.id, rec.tools || []);
      } else {
        e.connected = false;
        e.tools = []; // tools are shown only after a verified connect
        // Never leave a stale design-default "Setup required" badge on a
        // real connectable MCP (Stripe showed it and blocked Connect).
        e.setupRequired = false;
        if (rec && rec.custom) e.installed = true;
        else if (!rec) e.installed = false;
      }
    }
    // Custom servers created in a previous session reappear in the list.
    for (const [id, rec] of Object.entries(status)) {
      if (rec.custom && !extById(id)) {
        D.extensions.push({
          id, name: rec.custom.name || id, desc: rec.custom.description || ('Custom MCP server' + (rec.custom.sourceFile ? ' · ' + rec.custom.sourceFile : '')), icon: 'ms:extension',
          website: rec.custom.website || '', repo: rec.custom.repo || '', version: rec.custom.version || '', developer: 'Custom plugin',
          color: '', section: 'Custom', mcp: true, custom: true,
          installed: true, connected: !!rec.connected, connecting: !!(rec.connecting && !rec.connected), enabled: rec.enabled !== false,
          setupRequired: false,
          tools: rec.connected ? toolsWithSavedState(id, rec.tools || []) : [],
        });
      }
    }
  }

  function refreshMcpViews() {
    if (window.__vertexRefreshCust) window.__vertexRefreshCust();
    const list = $('#mcpList');
    if (list && D.renderSettingsPage) D.renderSettingsPage('mcp');
    renderMcpConnectingBanner();
  }

  /* While an MCP connects, always show WHAT is happening and a Cancel
     button — never a bare spinner with no website and no way out. */
  function renderMcpConnectingBanner() {
    const ext = D.extensions.find((e) => e.mcp && e.connecting);
    let banner = document.querySelector('.vx-mcp-connecting');
    if (!ext) { if (banner) banner.remove(); return; }
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'vx-mcp-connecting';
      banner.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:22px;z-index:9998;display:flex;align-items:center;gap:12px;max-width:min(92vw,560px);padding:12px 16px;border-radius:14px;background:var(--panel,#141416);color:var(--text,#f4f4f5);border:1px solid var(--border,#2a2a2e);box-shadow:0 12px 40px rgba(0,0,0,.45)';
      document.body.appendChild(banner);
    }
    banner.innerHTML = '<span class="vx-spinner" aria-label="Connecting"></span>'
      + '<span style="flex:1;line-height:1.4"><b>Connecting to ' + esc(ext.name) + '</b><br>'
      + '<span style="opacity:.8">' + esc(ext.connectPhase || 'Connecting…') + '</span></span>'
      + '<button class="btn" type="button" data-mcp-cancel="' + esc(ext.id) + '">Cancel</button>';
    const cancelBtn = banner.querySelector('[data-mcp-cancel]');
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      try { if (V.mcp.cancelConnect) await V.mcp.cancelConnect(ext.id); } catch { /* connect call reports */ }
    });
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
    V.mcp.onStatusChanged((status) => {
      applyMcpStatus(status);
      refreshMcpViews();
    });
  }
  // Network status pill removed from the UI.
  document.querySelector('#vxStatusPill')?.remove();
  window.addEventListener('offline', () => { D.toast('No internet connection'); });
  window.addEventListener('online', () => {
    D.toast('Back online');
    if (V.mcp && V.mcp.reconnectAll) V.mcp.reconnectAll().catch(() => {});
  });

  // Right-click any image (Files panel, chat, attachments, lightbox) -> Copy Image / Zoom / Show in Folder
  document.addEventListener('contextmenu', (ev) => {
    const img = ev.target.closest && ev.target.closest('#imgPreview, .vertex-image-card img, img.chat-img, .lb-img');
    if (!img || !img.src) return;
    ev.preventDefault(); ev.stopPropagation();
    document.querySelectorAll('.vertex-img-ctx').forEach((m) => m.remove());
    const relPath = img.dataset.relPath || img.getAttribute('alt') || '';
    const canReveal = !!(project && relPath && !relPath.startsWith('http') && img.id === 'imgPreview');
    const menu = document.createElement('div');
    menu.className = 'menu vertex-img-ctx';
    menu.innerHTML = '<button class="mi2" data-ictx="copy"><span class="ms">content_copy</span><span>Copy Image</span></button>'
      + '<button class="mi2" data-ictx="zoom"><span class="ms">zoom_in</span><span>Zoom Image</span></button>'
      + (canReveal ? '<button class="mi2" data-ictx="reveal"><span class="ms">folder_open</span><span>Show in Folder</span></button>' : '');
    document.body.appendChild(menu);
    const mw = menu.offsetWidth || 190, mh = menu.offsetHeight || 90;
    menu.style.left = Math.max(8, Math.min(ev.clientX, window.innerWidth - mw - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(ev.clientY, window.innerHeight - mh - 8)) + 'px';
    const closeCtx = () => menu.remove();
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ictx]');
      if (!b) return;
      e.stopPropagation();
      closeCtx();
      if (b.dataset.ictx === 'copy') copyImageReal(img);
      else if (b.dataset.ictx === 'zoom') img.click();
      else if (b.dataset.ictx === 'reveal' && V.project.revealFile) V.project.revealFile(relPath).catch(() => {});
    });
    setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) closeCtx(); }, { once: true }), 0);
  }, true);

  // Double-click empty top bar / toolbar area to toggle maximize/restore
  document.addEventListener('dblclick', (ev) => {
    const bar = ev.target.closest && ev.target.closest('.menubar, .toolbar');
    if (!bar) return;
    if (ev.target.closest('button, input, a, [role="button"]')) return;
    V.win.maximize();
  });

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
        + (needsSecret.help ? '<p style="opacity:.75;margin:0 0 14px;text-align:center;font-size:13px;line-height:1.5">' + esc(needsSecret.help) + '</p>' : '')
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

  function firebaseCodePrompt(ext, needs) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:9999';
      overlay.innerHTML = '<div role="dialog" aria-label="Firebase sign-in" style="background:var(--panel,#141416);color:var(--text,#f4f4f5);border:1px solid var(--border,#2a2a2e);border-radius:16px;max-width:480px;width:92%;padding:26px">'
        + '<div style="display:flex;justify-content:center;margin-bottom:12px">' + D.brandIconHTML(ext, true) + '</div>'
        + '<h3 style="margin:0 0 6px;text-align:center">Finish Firebase sign-in</h3>'
        + '<p style="opacity:.8;margin:0 0 10px;text-align:center;line-height:1.5">The Firebase sign-in page opened in your browser. '
        + (needs.sessionId ? 'First check the browser shows session ID <b>' + esc(needs.sessionId) + '</b>, then sign in and copy the authorization code.' : 'Sign in there and copy the authorization code.')
        + '</p>'
        + '<input type="text" id="firebaseCodeInput" placeholder="Paste authorization code" '
        + 'style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#2a2a2e);background:var(--input,#1b1b1e);color:inherit" autocomplete="off">'
        + '<div style="display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap">'
        + '<button class="btn" data-firebase-reopen>Reopen sign-in page</button>'
        + '<button class="btn" data-firebase-cancel>Cancel</button>'
        + '<button class="btn primary" data-firebase-connect>Connect</button></div></div>';
      document.body.appendChild(overlay);
      const input = overlay.querySelector('#firebaseCodeInput');
      input.focus();
      overlay.addEventListener('click', (e) => {
        if (e.target.closest('[data-firebase-cancel]')) { overlay.remove(); resolve(null); }
        if (e.target.closest('[data-firebase-reopen]') && V.shell && V.shell.openExternal) V.shell.openExternal(needs.url);
        if (e.target.closest('[data-firebase-connect]')) {
          const value = input.value.trim();
          overlay.remove();
          resolve(value || null);
        }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') overlay.querySelector('[data-firebase-connect]').click();
      });
    });
  }

  async function connectMcpReal(ext) {
    const isLocalFree = ['fetch', 'filesystem', 'memory', 'sequentialthinking'].includes(ext.id);
    if (!isLocalFree && !navigator.onLine) {
      D.toast('No internet connection — check your internet and try again.');
      return false;
    }
    if (ext.connecting) return false;
    ext.connecting = true;
    D.toast('Connecting to ' + ext.name + '…');
    refreshMcpViews();
    try {
      let res = await V.mcp.connect(ext.id);
      if (res && res.needsFirebaseCode) {
        ext.connectPhase = 'Waiting for Firebase authorization code…';
        refreshMcpViews();
        const code = await firebaseCodePrompt(ext, res.needsFirebaseCode);
        if (!code) {
          if (V.mcp.cancelConnect) await V.mcp.cancelConnect(ext.id).catch(() => {});
          D.toast(ext.name + ' not connected');
          return false;
        }
        ext.connectPhase = 'Finishing Firebase sign-in…';
        refreshMcpViews();
        res = await V.mcp.connect(ext.id, null, code);
      }
      if (res && res.needsSecret) {
        const secret = await secretPrompt(ext, res.needsSecret);
        if (!secret) { D.toast(ext.name + ' not connected'); return false; }
        D.toast('Connecting to ' + ext.name + '…');
        res = await V.mcp.connect(ext.id, secret);
      }
      const verified = verifiedMcpResult(res, ext.name);
      ext.installed = true; ext.connected = true; ext.connecting = false; ext.enabled = true; ext.setupRequired = false;
      ext.tools = toolsWithSavedState(ext.id, verified.tools);
      ext.accountEmail = verified.accountEmail || '';
      D.toast(ext.name + ' connected' + (ext.accountEmail ? ' as ' + ext.accountEmail : '') + ' — ' + verified.toolCount + ' tools available');
      refreshMcpViews();
      return true;
    } catch (e) {
      ext.connected = false; ext.connecting = false; ext.tools = [];
      D.toast(/cancelled/i.test(errText(e)) ? ext.name + ' connection cancelled' : ext.name + ' not connected: ' + errText(e));
      refreshMcpViews();
      return false;
    } finally {
      ext.connecting = false;
      refreshMcpViews();
      pollMcpStatus();
    }
  }

  async function disconnectMcpReal(ext, remove) {
    try {
      if (remove && ext.custom && V.mcp.removeCustom) {
        await V.mcp.removeCustom(ext.id);
        const i = D.extensions.indexOf(ext);
        if (i >= 0) D.extensions.splice(i, 1);
        D.toast(ext.name + ' removed');
        refreshMcpViews();
        return true;
      }
      await V.mcp.disconnect(ext.id);
    } catch (e) {
      D.toast(ext.name + ' could not be ' + (remove ? 'removed' : 'disconnected') + ': ' + errText(e));
      pollMcpStatus();
      refreshMcpViews();
      return false;
    }
    ext.connected = false; ext.connecting = false; ext.expanded = false; ext.tools = [];
    if (remove) ext.installed = false;
    D.toast(ext.name + (remove ? ' removed' : ' disconnected'));
    refreshMcpViews();
    return true;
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
          const want = label === 'Enable';
          try {
            await V.mcp.setEnabled(ext.id, want);
            ext.enabled = want;
            D.toast(ext.name + (want ? ' enabled' : ' disabled'));
          } catch (e) { D.toast(ext.name + ' could not be ' + (want ? 'enabled' : 'disabled') + ': ' + errText(e)); }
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
      if (!ext.connected && !ext.connecting) await connectMcpReal(ext);
    } else if (disconnect) await disconnectMcpReal(ext, false);
    else if (remove) await disconnectMcpReal(ext, true);
    else if (enable) {
      const want = !ext.enabled;
      try {
        await V.mcp.setEnabled(ext.id, want);
        ext.enabled = want;
        D.toast(ext.name + (want ? ' enabled' : ' disabled'));
      } catch (e) { D.toast(ext.name + ' could not be ' + (want ? 'enabled' : 'disabled') + ': ' + errText(e)); }
      refreshMcpViews();
    }
  }, true);

  // Upload a custom MCP plugin file (.zip/.js/.mjs/.cjs/.py/.json):
  // validated first, then a real initialize + tools/list test. It is
  // only kept/Connected if it passes; otherwise the exact problem and
  // how to fix it are shown in a clear error box (not just a toast).
  function showMcpUploadResult(html, isError) {
    let box = $('#mcpUploadStatus');
    if (!box) {
      // Upload started from Customizations: show the result in a modal
      // so the exact error + fix is never lost.
      document.querySelectorAll('.vx-upload-result').forEach((m) => m.remove());
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay vx-upload-result';
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:9999';
      overlay.innerHTML = '<div role="dialog" aria-label="Plugin upload result" style="background:var(--panel,#141416);color:var(--text,#f4f4f5);border:1px solid var(--border,#2a2a2e);border-radius:16px;max-width:520px;width:92%;padding:22px">'
        + '<div id="mcpUploadStatus"></div>'
        + '<div style="display:flex;justify-content:flex-end;margin-top:16px"><button class="btn btn-accent" data-upload-close>Close</button></div></div>';
      document.body.appendChild(overlay);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay || e.target.closest('[data-upload-close]')) overlay.remove();
      });
      box = overlay.querySelector('#mcpUploadStatus');
    }
    if (box) {
      box.innerHTML = html;
      box.style.cssText = 'margin-top:12px;padding:12px 14px;border-radius:12px;line-height:1.5;'
        + (isError
          ? 'background:rgba(248,81,73,.10);border:1px solid rgba(248,81,73,.45)'
          : 'background:rgba(63,185,80,.10);border:1px solid rgba(63,185,80,.45)');
    }
  }
  let mcpUploadBusy = false;
  async function uploadMcpPlugin(btn) {
    if (mcpUploadBusy || !V.mcp.uploadPlugin) return;
    mcpUploadBusy = true;
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="vx-spinner" aria-label="Checking plugin"></span> Checking plugin…'; }
    try {
      const res = await V.mcp.uploadPlugin();
      if (!res || res.cancelled) return;
      if (!res.ok) {
        const err = res.error || {};
        showMcpUploadResult(
          '<b>This plugin cannot run in Vertex yet.</b><br>' + esc(err.message || 'Unknown error.')
          + (err.hint ? '<br><span style="opacity:.85">' + esc(err.hint) + '</span>' : '')
          + (err.detail && err.detail !== err.message
            ? '<details style="margin-top:8px"><summary style="cursor:pointer;opacity:.8">Technical detail</summary>'
              + '<pre style="white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font-size:.85em;opacity:.85">' + esc(err.detail) + '</pre></details>'
            : ''),
          true);
        D.toast('Plugin not added — see the error below the upload button');
        const box = $('#mcpUploadStatus');
        if (box) box.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (!extById(res.id)) {
        D.extensions.push({
          id: res.id, name: res.name,
          desc: res.description || ('Custom MCP plugin' + (res.custom && res.custom.sourceFile ? ' · ' + res.custom.sourceFile : '')),
          icon: 'ms:extension', color: '', section: 'Custom', mcp: true, custom: true,
          installed: true, connected: true, enabled: true, setupRequired: false,
          developer: 'Custom plugin', version: res.version || '',
          website: (res.custom && res.custom.website) || '', repo: (res.custom && res.custom.repo) || '',
          tools: toolsWithSavedState(res.id, res.tools || []),
        });
      }
      D.toast(res.name + ' connected — ' + res.toolCount + ' tools available');
      refreshMcpViews();
      showMcpUploadResult(
        '<b>' + esc(res.name) + ' is connected.</b> ' + res.toolCount
        + ' tool' + (res.toolCount === 1 ? '' : 's') + ' available: '
        + esc((res.tools || []).slice(0, 12).join(', '))
        + ((res.tools || []).length > 12 ? ', …' : ''),
        false);
    } catch (e) {
      showMcpUploadResult('<b>This plugin cannot run in Vertex yet.</b><br>' + esc(errText(e)), true);
    } finally {
      mcpUploadBusy = false;
      if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = oldHtml; }
    }
  }
  document.addEventListener('click', (ev) => {
    const up = ev.target.closest('#mcpUploadPlugin, #custCreatePlugin');
    if (!up) return;
    ev.preventDefault(); ev.stopPropagation();
    uploadMcpPlugin(up);
  }, true);

  // Custom MCP server form: Test verifies then removes the temporary
  // server (nothing kept/connected); Add keeps it only after verification.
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
    const id = (test ? 'custom-mcp-test-' : 'custom-mcp-') + Date.now();
    const custom = isRemote
      ? { type: 'remote', url: cmd, name }
      : { type: 'local', command: cmd, name };
    const btn = test || add;
    const oldLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = test ? 'Testing…' : 'Connecting…';
    try {
      const res = await V.mcp.addCustom(id, custom, envText || undefined);
      if (res && (res.needsSecret || res.ok === false)) {
        const err = (res && res.error) || {};
        showMcpUploadResult(
          '<b>' + esc(name) + ' could not connect.</b><br>' + esc(err.message || res.error || 'Unknown error.')
          + (err.hint ? '<br><span style="opacity:.85">' + esc(err.hint) + '</span>' : '')
          + (err.detail && err.detail !== err.message
            ? '<details style="margin-top:8px"><summary style="cursor:pointer;opacity:.8">Technical detail</summary>'
              + '<pre style="white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font-size:.85em;opacity:.85">' + esc(err.detail) + '</pre></details>'
            : ''),
          true);
        D.toast(name + ' not connected — see the error below');
        if (test && V.mcp.removeCustom) await V.mcp.removeCustom(id).catch(() => {});
        return;
      }
      const verified = verifiedMcpResult(res, name);
      if (test) {
        // Test only: remove the temporary server so nothing stays connected.
        if (V.mcp.removeCustom) await V.mcp.removeCustom(id);
        showMcpUploadResult(
          '<b>' + esc(name) + ' test passed.</b> ' + verified.toolCount
          + ' tools answered. It is not added yet — click Add Server to keep it connected.',
          false);
        D.toast(name + ' test passed — not added yet');
        return;
      }
      D.extensions.push({
        id, name, desc: (isRemote ? 'Remote MCP server · ' : 'Local MCP server · ') + cmd,
        icon: 'ms:extension', color: '', section: 'Custom', mcp: true, custom: true,
        installed: true, connected: true, enabled: true, setupRequired: false, version: '',
        tools: toolsWithSavedState(id, verified.tools),
      });
      D.toast(name + ' connected — ' + verified.toolCount + ' tools available');
      if (D.renderSettingsPage) D.renderSettingsPage('mcp');
    } catch (e) {
      if (test && V.mcp.removeCustom) await V.mcp.removeCustom(id).catch(() => {});
      D.toast(name + ' not connected: ' + errText(e));
    } finally { btn.disabled = false; btn.textContent = oldLabel; }
  }, true);

  /* MCP + built-in tool approval card (same pattern as command approval). */
  let currentChatHolder = null;
  const openApprovals = new Map(); // requestId -> card
  function dismissOpenApprovals() {
    for (const [reqId, card] of openApprovals.entries()) {
      V.mcp.approvalResponse(reqId, false).catch(() => {});
      card.remove();
    }
    openApprovals.clear();
    document.querySelectorAll('.approval').forEach((c) => c.remove());
  }
  if (V.mcp.onApprovalRequest) {
    V.mcp.onApprovalRequest((req) => {
      if (allowMcpInChat && !req.outsideProject) { V.mcp.approvalResponse(req.requestId, true); return; }
      const card = document.createElement('div');
      card.className = 'approval';
      const ext = extById(req.serverId);
      const builtinTitles = {
        run_terminal: req.outsideProject ? 'Allow System-Wide Command' : 'Allow Terminal Command',
        send_terminal_input: 'Send Terminal Input',
        write_file: 'Allow File Write',
        edit_file: 'Allow File Edit',
        copy_or_move_file: 'Allow File Copy / Move',
        delete_file: 'Allow File Delete',
      };
      const isBuiltin = req.serverId === 'vertex';
      const a = req.args || {};
      const cwdNote = a.cwd ? ' in <code>' + esc(a.cwd) + '</code>' : (project ? ' in <b>' + esc(project.name) + '</b>' : ' on your computer');
      const detail = req.toolName === 'run_terminal'
        ? 'Vertex wants to run this command' + cwdNote + ':'
          + '<pre class="md-code" style="white-space:pre-wrap;margin:8px 0 0">' + esc(a.command || '') + '</pre>'
        : req.toolName === 'send_terminal_input'
          ? 'Vertex wants to send input <code>' + esc(a.input || '(Enter)') + '</code> to the running terminal.'
        : (req.toolName === 'write_file' || req.toolName === 'edit_file' || req.toolName === 'delete_file')
          ? 'Vertex wants to ' + (req.toolName === 'write_file' ? 'write' : req.toolName === 'delete_file' ? 'delete' : 'edit')
            + ' <code>' + esc(a.path || '') + '</code>'
            + (project ? ' in <b>' + esc(project.name) + '</b>' : '') + '.'
          : req.toolName === 'copy_or_move_file'
            ? 'Vertex wants to ' + (a.mode === 'move' ? 'move' : 'copy') + ' <code>' + esc(a.from || '') + '</code> → <code>' + esc(a.to || '') + '</code>.'
            : 'Vertex wants to use the ' + esc(ext ? ext.name : req.serverId) + ' MCP tool <code>' + esc(req.toolName) + '</code>.';
      card.innerHTML = '<div class="a-ic"><span class="ms">' + (req.toolName === 'run_terminal' ? 'terminal' : 'shield') + '</span></div>'
        + '<div class="a-body"><div class="a-title">'
        + (isBuiltin ? (builtinTitles[req.toolName] || 'Allow Tool') : 'Allow MCP Tool')
        + (req.outsideProject ? ' <span class="badge pending" style="background:rgba(251,191,36,.18);color:var(--amber)">Outside Project</span>' : ' <span class="badge pending">Pending</span>') + '</div>'
        + '<div class="a-detail">' + detail + '</div></div>'
        + '<div class="a-btns"><button class="btn" data-ap="deny">Deny</button>'
        + '<button class="btn btn-accent" data-ap="once">Allow Once</button>'
        + (req.outsideProject ? '' : '<button class="btn" data-ap="chat">Allow in This Chat</button>') + '</div>';
      openApprovals.set(req.requestId, card);
      mountAboveComposer(card); notifyUser('Vertex — Approval needed', 'Vertex is waiting for your approval.');
      card.addEventListener('click', (e) => {
        const b = e.target.closest('[data-ap]');
        if (!b || card.dataset.handled) return;
        card.dataset.handled = '1';
        openApprovals.delete(req.requestId);
        const approved = b.dataset.ap !== 'deny';
        if (b.dataset.ap === 'chat') allowMcpInChat = true;
        card.remove();
        if (activeWork) {
          const stepKey = req.toolName + ':' + (a && (a.path || a.from || a.command || a.query) ? String(a.path || a.from || a.command || a.query).slice(0, 60) : '');
          activeWork.addStep(stepKey, approved ? 'Approved — running…' : 'Denied', approved ? 'running' : 'denied');
        }
        V.mcp.approvalResponse(req.requestId, approved).catch(() => {});
      });
    });
  }

  /* ---------- voice: record first, normalize audio, then transcribe ---------- */
  let recorder = null, chunks = [], stream = null;
  async function resolveMicConstraint() {
    const base = {
      channelCount: 1,
      sampleRate: 16000,
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
    };
    try {
      const want = D.state.mic;
      if (want && want !== 'System default' && navigator.mediaDevices.enumerateDevices) {
        const devs = await navigator.mediaDevices.enumerateDevices();
        const match = devs.find((d) => d.kind === 'audioinput' && d.label === want);
        if (match && match.deviceId) base.deviceId = { exact: match.deviceId };
      }
    } catch { /* fall back to default */ }
    return base;
  }
  document.addEventListener('click', async (ev) => {
    const mic = ev.target.closest('#micBtn');
    if (!mic) return;
    ev.preventDefault(); ev.stopPropagation();
    if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
    // Local Whisper works offline: no internet check here.
    try {
      const audioOpts = await resolveMicConstraint();
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioOpts });
      chunks = [];
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
      const recOpts = mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : { audioBitsPerSecond: 128000 };
      recorder = new MediaRecorder(stream, recOpts);
      const recordedMime = recorder.mimeType;
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = async () => {
        mic.classList.remove('recording');
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: recordedMime || 'audio/webm' });
        if (blob.size < 1800) { D.toast('Recording was too short — press the mic, speak clearly, then press again.'); return; }
        mic.classList.add('transcribing');
        const sendBtnEl = document.querySelector('#sendBtn');
        if (sendBtnEl) { sendBtnEl.disabled = true; sendBtnEl.setAttribute('aria-disabled','true'); sendBtnEl.style.opacity='.45'; sendBtnEl.style.pointerEvents='none'; }
        const prevText = ($('#composerInput') ? $('#composerInput').innerText.trim() : '');
        D.setComposerText('Transcribing…');
        try {
          let wavBlob;
          try { wavBlob = await blobToWav16k(blob); }
          catch (convErr) {
            throw new Error(convErr && convErr.userMsg ? convErr.userMsg : 'Could not process the recording on this computer. Try again.');
          }
          const buf = new Uint8Array(await wavBlob.arrayBuffer());
          let bin = '';
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
          const res = await V.voice.transcribe(btoa(bin), wavBlob.type, D.state.voiceLangCode || 'auto');
          if (!res.text) throw new Error('No speech was detected. Press the mic and speak clearly.');
          D.setComposerText((prevText && prevText !== 'Transcribing…' ? prevText + ' ' : '') + res.text);
          const input = $('#composerInput'); if (input) input.focus();
        } catch (e) {
          D.setComposerText(prevText && prevText !== 'Transcribing…' ? prevText : '');
          D.toast(errText(e));
        } finally {
          mic.classList.remove('transcribing');
          const sb = document.querySelector('#sendBtn');
          if (sb) { sb.disabled = false; sb.removeAttribute('aria-disabled'); sb.style.opacity=''; sb.style.pointerEvents=''; }
        }
      };
      recorder.start(250);
      refreshMicDeviceOptions(false);
      mic.classList.add('recording'); // red button + waveform from the design
    } catch (e) {
      D.toast('Microphone permission was denied. Allow microphone access for Vertex and try again.');
    }
  }, true);

  /* Decode recorded audio, trim silence, normalize volume, and encode as 16kHz mono WAV. */
  async function blobToWav16k(blob) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    try {
      const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
      const rate = 16000;
      const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * rate)), rate);
      const src = offline.createBufferSource();
      src.buffer = audio; src.connect(offline.destination); src.start();
      const rendered = await offline.startRendering();
      const raw = rendered.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < raw.length; i++) {
        const a = Math.abs(raw[i]);
        if (a > peak) peak = a;
      }
      if (peak < 0.004) {
        const err = new Error('Mic silent');
        err.userMsg = 'No audio was captured — check your microphone device or volume.';
        throw err;
      }
      // Trim long leading/trailing silence while keeping 250ms padding around speech.
      const thresh = Math.max(0.006, peak * 0.04);
      let start = 0;
      while (start < raw.length && Math.abs(raw[start]) < thresh) start++;
      let end = raw.length - 1;
      while (end > start && Math.abs(raw[end]) < thresh) end--;
      const pad = Math.floor(rate * 0.25);
      start = Math.max(0, start - pad);
      end = Math.min(raw.length - 1, end + pad);
      const samples = raw.subarray(start, end + 1);
      const gain = peak < 0.85 ? Math.min(12, 0.85 / peak) : 1;
      const buffer = new ArrayBuffer(44 + samples.length * 2);
      const view = new DataView(buffer);
      const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
      writeStr(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true);
      writeStr(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
      view.setUint16(22, 1, true); view.setUint32(24, rate, true);
      view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      writeStr(36, 'data'); view.setUint32(40, samples.length * 2, true);
      for (let i = 0; i < samples.length; i++) {
        const v = Math.max(-1, Math.min(1, samples[i] * gain));
        view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
      }
      return new Blob([buffer], { type: 'audio/wav' });
    } finally {
      ctx.close().catch(() => {});
    }
  }

  /* ---------- mock sweep: review/tasks/overview show only real data ---------- */
  let reviewIndex = 0;
  function visibleRealChanges() {
    return realChanges.filter((c) => c.convId === currentConvId);
  }
  function renderRealReview(body) {
    const list = visibleRealChanges();
    if (!list.length) {
      body.innerHTML = '<div style="padding:18px;opacity:.75">No changes yet in this chat. When the AI edits files here, the real diff will appear for review.</div>';
      return;
    }
    if (reviewIndex >= list.length) reviewIndex = list.length - 1;
    if (reviewIndex < 0) reviewIndex = 0;
    const c = list[reviewIndex];
    body.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">'
      + '<button class="btn" data-review-prev ' + (reviewIndex === 0 ? 'disabled' : '') + '><span class="ms">chevron_left</span>Previous</button>'
      + '<span style="flex:1;text-align:center;opacity:.8">File ' + (reviewIndex + 1) + ' of ' + list.length + '</span>'
      + '<button class="btn" data-review-next ' + (reviewIndex >= list.length - 1 ? 'disabled' : '') + '>Next<span class="ms">chevron_right</span></button></div>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">'
      + list.map((x, i) => '<button class="btn' + (i === reviewIndex ? ' btn-accent' : '') + '" data-review-goto="' + i + '">'
        + esc(x.path) + ' +' + (x.added || 0) + ' -' + (x.removed || 0) + '</button>').join('')
      + '</div>'
      + '<div class="diff-head"><b style="font-weight:500">' + esc(c.path) + '</b>'
      + '<span style="color:var(--green)">+' + (c.added || 0) + '</span><span style="color:var(--red)">-' + (c.removed || 0) + '</span>'
      + '<span class="sp"></span></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px"><button class="btn" data-reject-change="' + esc(c.id || '') + '">Reject this file</button><button class="btn btn-accent" data-accept-change="' + esc(c.id || '') + '">Accept this file</button><span style="flex:1"></span><button class="btn" data-reject-all>Reject all</button><button class="btn" data-accept-all>Accept all</button></div>'
      + '<div class="vx-diff-view">' + String(c.diff || '').split('\n').map((line) => {
        const cls = line.startsWith('+++') || line.startsWith('---') ? 'hdr'
          : line.startsWith('+') ? 'add'
          : line.startsWith('-') ? 'del' : '';
        return '<div class="vx-diff-line' + (cls ? ' ' + cls : '') + '">' + esc(line || ' ') + '</div>';
      }).join('') + '</div>';
  }
  async function renderRealTasks(body) {
    let servers = [];
    try { servers = (await V.terminal.state()).servers || []; } catch (e) { /* none */ }
    if (!servers.length) {
      body.innerHTML = '<div style="padding:18px;opacity:.75">No background tasks running. Dev servers started by Vertex will appear here.</div>';
      return;
    }
    body.innerHTML = servers.map((x) => '<div class="task-row"><span class="ms">terminal</span>'
      + '<div style="flex:1"><div class="t1">Dev server' + (x.verified ? ' <span class="badge" style="color:var(--green,#3fb950)">Verified</span>' : ' <span class="badge">Not verified yet</span>') + '</div><div class="t2">' + esc(x.command)
      + (x.expUrl || x.url ? ' · ' + esc(x.expUrl || x.url) : '') + '</div></div>'
      + '<button class="btn" data-stop-real-server="' + esc(x.id || '') + '">Stop</button></div>').join('');
  }
  document.addEventListener('click', async (ev) => {
    const acc = ev.target.closest('[data-accept-change]');
    const rej = ev.target.closest('[data-reject-change]');
    const stop = ev.target.closest('[data-stop-real-server]');
    const rPrev = ev.target.closest('[data-review-prev]');
    const rNext = ev.target.closest('[data-review-next]');
    const rGoto = ev.target.closest('[data-review-goto]');
    const rAccAll = ev.target.closest('[data-accept-all]');
    const rRejAll = ev.target.closest('[data-reject-all]');
    if (rPrev || rNext || rGoto || rAccAll || rRejAll) {
      ev.preventDefault(); ev.stopPropagation();
      const body = document.querySelector('.rp-body');
      const list = visibleRealChanges();
      if (rPrev) reviewIndex = Math.max(0, reviewIndex - 1);
      if (rNext) reviewIndex = Math.min(Math.max(0, list.length - 1), reviewIndex + 1);
      if (rGoto) reviewIndex = Number(rGoto.dataset.reviewGoto) || 0;
      if (rAccAll) {
        const n = list.length;
        for (let i = realChanges.length - 1; i >= 0; i--) {
          if (realChanges[i].convId === currentConvId) realChanges.splice(i, 1);
        }
        reviewIndex = 0;
        document.querySelectorAll('#threadView .changed').forEach((bar) => {
          bar.innerHTML = '<span class="ms" style="font-size:16px;color:var(--green)">check_circle</span><span>All changes accepted</span>';
        });
        D.toast(n ? 'Accepted ' + n + ' file change' + (n === 1 ? '' : 's') + ' in this chat' : 'No changes to accept in this chat');
      }
      if (rRejAll) {
        let rejected = 0;
        const failures = [];
        for (const ch of [...list].reverse()) {
          try {
            await V.project.revertChange({ path: ch.path, before: ch.before, existed: ch.existed });
            const i = realChanges.indexOf(ch);
            if (i >= 0) realChanges.splice(i, 1);
            rejected++;
          } catch (e) { failures.push(ch.path + ': ' + errText(e)); }
        }
        reviewIndex = 0;
        if (!failures.length) {
          document.querySelectorAll('#threadView .changed').forEach((bar) => {
            bar.innerHTML = '<span class="ms" style="font-size:16px;color:var(--muted)">undo</span><span>Changes rolled back</span>';
          });
          D.toast(rejected ? 'Rejected ' + rejected + ' file change' + (rejected === 1 ? '' : 's') + ' — rolled back' : 'No changes to reject in this chat');
        } else {
          D.toast('Rejected ' + rejected + ' of ' + list.length + '; ' + failures.length + ' could not be rolled back — ' + failures[0]);
        }
        refreshProjectFilesLive();
      }
      if (body) renderRealReview(body);
      return;
    }
    if (stop) {
      ev.preventDefault(); ev.stopPropagation();
      const targetId = stop.dataset.stopRealServer || undefined;
      try {
        await V.terminal.stopServer(targetId || undefined);
        D.toast('Server stopped');
      } catch (e) { D.toast('Server could not be stopped: ' + errText(e)); }
      const body = document.querySelector('.rp-body');
      if (body && D.state.panel === 'tasks') renderRealTasks(body);
      renderTerminalStatusBar();
      return;
    }
    if (!acc && !rej) return;
    ev.preventDefault(); ev.stopPropagation();
    const id = (acc || rej).dataset.acceptChange || (acc || rej).dataset.rejectChange;
    const idx = realChanges.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const change = realChanges[idx];
    if (rej) {
      try {
        await V.project.revertChange({ path: change.path, before: change.before, existed: change.existed });
        D.toast('Rejected — ' + change.path + ' rolled back');
        refreshProjectFilesLive();
      } catch (e) { D.toast(errText(e)); return; }
    } else D.toast('Accepted ' + change.path);
    realChanges.splice(idx, 1);
    if (!visibleRealChanges().length) {
      document.querySelectorAll('#threadView .changed').forEach((bar) => {
        bar.innerHTML = rej
          ? '<span class="ms" style="font-size:16px;color:var(--muted)">undo</span><span>Changes rolled back</span>'
          : '<span class="ms" style="font-size:16px;color:var(--green)">check_circle</span><span>All changes accepted</span>';
      });
    }
    const body = document.querySelector('.rp-body');
    if (body) renderRealReview(body);
  }, true);
  new MutationObserver(() => {
    // Design's static approval card is demo content — never show it.
    const demoApproval = document.querySelector('#approvalCard');
    if (demoApproval && !demoApproval.hidden) demoApproval.hidden = true;
    const body = document.querySelector('.rp-body');
    if (body) {
      if (body.querySelector('[data-real-review]')) renderRealReview(body);
      else if (body.querySelector('[data-real-tasks]')) renderRealTasks(body);
    }
    // Overview background-task count = real running servers; hidden at 0.
    document.querySelectorAll('[data-task-count]').forEach((pill) => {
      if (pill.dataset.vertexReal) return;
      pill.dataset.vertexReal = '1';
      V.terminal.state().then((st) => {
        const n = (st.servers || []).length;
        pill.textContent = String(n);
        pill.hidden = !n;
      }).catch(() => { pill.hidden = true; });
    });
  }).observe(document.body, { childList: true, subtree: true });


  /* ---------- updates + privacy disclosure (Settings injection) ---------- */
  let updateUiState = { status: 'idle' };
  function updateStatusText(st, version) {
    if (!st) return '';
    if (st.status === 'downloading') return 'Downloading Vertex ' + (st.version || '') + '… ' + (st.progress || 0) + '%';
    if (st.status === 'downloaded') return 'Vertex ' + (st.version || '') + ' is ready — restart to update.';
    if (st.status === 'up-to-date') return 'Vertex ' + (version || st.version || '') + ' is up to date.';
    if (st.status === 'error') return (st.errorKind === 'install' ? 'Update install failed: '
      : st.errorKind === 'download' ? 'Update download failed: ' : 'Update check failed: ')
      + (st.error || 'unknown error');
    if (st.status === 'dev') return 'Updates are checked in the installed app.';
    return 'Vertex ' + (version || '') + ' — updates check automatically.';
  }
  /* ---------- visible update progress (main UI) ----------
     Downloading used to be visible only inside Settings, so on the
     main screen there was no way to tell an update was downloading.
     This banner lives bottom-left on every screen: spinner + % + MB
     while downloading, then "Restart to Update" when ready. */
  let updateBannerDismissedFor = '';
  let updateWasDownloading = false;
  function fmtMB(bytes) {
    if (!bytes) return '';
    return (bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1) + ' MB';
  }
  function ensureUpdateBanner() {
    let el = document.getElementById('vxUpdateBanner');
    if (el) return el;
    if (!document.getElementById('vxUpdateBannerStyle')) {
      const style = document.createElement('style');
      style.id = 'vxUpdateBannerStyle';
      style.textContent = '@keyframes vxUpdateSpin{to{transform:rotate(360deg)}}'
        + '#vxUpdateBanner{transition:opacity .2s ease,transform .2s ease}'
        + '#vxUpdateBanner .vx-ub-spin{animation:vxUpdateSpin .8s linear infinite}';
      document.head.appendChild(style);
    }
    el = document.createElement('div');
    el.id = 'vxUpdateBanner';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:930;width:min(340px,calc(100vw - 32px));'
      + 'background:var(--panel);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow);'
      + 'padding:14px 16px;display:none;color:var(--text);font-family:var(--ui-font)';
    el.innerHTML = '<div style="display:flex;align-items:center;gap:10px">'
      + '<span class="vx-ub-spin" id="vxUbSpin" style="width:16px;height:16px;flex:none;border-radius:50%;'
      + 'border:2px solid var(--border);border-top-color:var(--accent)"></span>'
      + '<div style="min-width:0;flex:1"><div id="vxUbTitle" style="font-weight:600;font-size:.9643rem"></div>'
      + '<div id="vxUbSub" style="color:var(--muted);font-size:.8571rem;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div></div>'
      + '<span id="vxUbPct" style="font-weight:600;font-size:.9643rem;color:var(--accent)"></span>'
      + '<button id="vxUbClose" type="button" aria-label="Close" title="Close" '
      + 'style="flex:none;width:26px;height:26px;margin:-4px -6px -4px 0;padding:0;border:none;border-radius:8px;'
      + 'background:transparent;color:var(--muted);cursor:pointer;display:flex;align-items:center;justify-content:center">'
      + '<svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">'
      + '<path d="M1 1l12 12M13 1L1 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div>'
      + '<div id="vxUbTrack" role="progressbar" aria-label="Update download progress" aria-valuemin="0" aria-valuemax="100" '
      + 'style="height:6px;border-radius:999px;background:var(--hover);margin-top:11px;overflow:hidden">'
      + '<div id="vxUbFill" style="height:100%;width:0%;border-radius:999px;background:var(--accent);transition:width .25s ease"></div></div>'
      + '<div id="vxUbActions" style="display:none;gap:8px;margin-top:12px">'
      + '<button id="vxUbRestart" type="button" style="flex:1;padding:7px 14px;border-radius:999px;border:1px solid var(--accent);'
      + 'background:var(--accent);color:var(--btn-text,#0b1002);font-weight:600;cursor:pointer">Restart to Update</button>'
      + '<button id="vxUbLater" type="button" style="padding:7px 14px;border-radius:999px;border:1px solid var(--border);'
      + 'background:var(--hover);color:var(--text);cursor:pointer">Later</button></div>';
    document.body.appendChild(el);
    /* Restart/Retry handler is set per-state in paintUpdateBanner
       (onclick only, so it can never fire twice). */
    el.querySelector('#vxUbLater').addEventListener('click', () => {
      updateBannerDismissedFor = (updateUiState.status || '') + ':' + (updateUiState.version || '');
      el.style.display = 'none';
    });
    /* Cross close: hides the banner only — the download keeps
       running in the background, and the banner comes back as
       "Update ready" once the download finishes. */
    const closeBtn = el.querySelector('#vxUbClose');
    closeBtn.addEventListener('mouseenter', () => { closeBtn.style.background = 'var(--hover)'; closeBtn.style.color = 'var(--text)'; });
    closeBtn.addEventListener('mouseleave', () => { closeBtn.style.background = 'transparent'; closeBtn.style.color = 'var(--muted)'; });
    closeBtn.addEventListener('click', () => {
      updateBannerDismissedFor = (updateUiState.status || '') + ':' + (updateUiState.version || '');
      el.style.display = 'none';
    });
    return el;
  }
  function paintUpdateBanner(st) {
    if (!st) return;
    updateUiState = st;
    const el = ensureUpdateBanner();
    const title = el.querySelector('#vxUbTitle');
    const sub = el.querySelector('#vxUbSub');
    const pct = el.querySelector('#vxUbPct');
    const fill = el.querySelector('#vxUbFill');
    const track = el.querySelector('#vxUbTrack');
    const spin = el.querySelector('#vxUbSpin');
    const actions = el.querySelector('#vxUbActions');
    const restartBtn = el.querySelector('#vxUbRestart');
    const laterBtn = el.querySelector('#vxUbLater');
    const dismissKey = (st.status || '') + ':' + (st.version || '');
    if (st.status === 'downloading') {
      updateWasDownloading = true;
      if (updateBannerDismissedFor === dismissKey) { el.style.display = 'none'; return; }
      const progress = Math.max(0, Math.min(100, Number(st.progress) || 0));
      title.textContent = 'Downloading update…';
      sub.textContent = 'Vertex ' + (st.version || '')
        + (st.totalBytes ? ' · ' + fmtMB(st.receivedBytes) + ' of ' + fmtMB(st.totalBytes)
          : (st.receivedBytes ? ' · ' + fmtMB(st.receivedBytes) + ' downloaded' : ''));
      pct.textContent = progress + '%';
      fill.style.width = progress + '%';
      track.setAttribute('aria-valuenow', String(progress));
      track.style.display = ''; spin.style.display = ''; actions.style.display = 'none';
      el.style.display = 'block';
    } else if (st.status === 'downloaded' || st.status === 'installing') {
      if (updateBannerDismissedFor === dismissKey) { el.style.display = 'none'; return; }
      title.textContent = st.status === 'installing' ? 'Installing update…' : 'Update ready';
      sub.textContent = 'Vertex ' + (st.version || '') + (st.status === 'installing' ? '' : ' — restart to finish updating');
      pct.textContent = '100%';
      fill.style.width = '100%';
      track.setAttribute('aria-valuenow', '100');
      track.style.display = ''; spin.style.display = st.status === 'installing' ? '' : 'none';
      actions.style.display = st.status === 'downloaded' ? 'flex' : 'none';
      restartBtn.textContent = 'Restart to Update'; laterBtn.textContent = 'Later';
      el.style.display = 'block';
    } else if (st.status === 'error' && (updateWasDownloading || st.errorKind === 'install')) {
      if (updateBannerDismissedFor === dismissKey) { el.style.display = 'none'; return; }
      title.textContent = st.errorKind === 'install' ? 'Update install failed'
        : st.errorKind === 'check' ? 'Update check failed' : 'Update download failed';
      sub.textContent = st.error || 'Please check your connection and try again.';
      sub.title = sub.textContent;
      pct.textContent = '';
      track.style.display = 'none'; spin.style.display = 'none';
      actions.style.display = 'flex';
      restartBtn.textContent = 'Retry';
      /* Install errors retry the install only — the installer is
         already downloaded, never re-download it for a busy file. */
      restartBtn.onclick = () => {
        if (!V.updates) return;
        if (st.errorKind === 'install') V.updates.install().catch(() => {});
        else { updateWasDownloading = false; V.updates.check().catch(() => {}); }
      };
      laterBtn.textContent = 'Dismiss';
      el.style.display = 'block';
    } else {
      if (st.status !== 'error') updateWasDownloading = false;
      el.style.display = 'none';
    }
    if (st.status === 'downloaded') {
      restartBtn.onclick = () => { if (V.updates) V.updates.install().catch(() => {}); };
    }
  }
  if (V.updates) {
    V.updates.onEvent((st) => paintUpdateBanner(st));
    V.updates.state().then((r) => { if (r && r.state) paintUpdateBanner(r.state); }).catch(() => {});
  }
  /* Top-menu "Check for Updates" must run the real backend check.
     It previously showed a hardcoded "0.1.0 — you are up to date"
     toast without contacting the update server. */
  window.__vertexCheckForUpdates = async () => {
    if (!V.updates) { D.toast('Updates are checked in the installed app'); return; }
    D.toast('Checking for updates…');
    try {
      const r = await V.updates.check();
      if (r && r.version) window.__vertexAppVersion = r.version;
      updateUiState = (r && r.state) || updateUiState;
      if (updateUiState.status === 'downloaded') {
        D.toast('Vertex ' + (updateUiState.version || '') + ' is ready — restart to update');
      } else if (updateUiState.status === 'downloading') {
        D.toast('Downloading Vertex ' + (updateUiState.version || '') + '… ' + (updateUiState.progress || 0) + '%');
      } else if (updateUiState.status === 'up-to-date') {
        D.toast('Vertex ' + ((r && r.version) || updateUiState.version || '') + ' — you are up to date');
      } else if (updateUiState.status === 'error') {
        D.toast(updateStatusText(updateUiState, r && r.version));
      } else if (updateUiState.status === 'dev') {
        D.toast('Updates are checked in the installed app');
      } else {
        D.toast(updateStatusText(updateUiState, r && r.version));
      }
    } catch (e) {
      D.toast('Update check failed: ' + errText(e));
    }
  };
  function injectUpdatePrivacyCard() {
    if (document.getElementById('vxUpdatePrivacyCard')) return;
    // Anchor: Settings General account row / any settings page container.
    const anchor = document.querySelector('#signOutBtn')
      || document.querySelector('[data-settings-page], .settings-page, .set-body');
    if (!anchor) return;
    const host = anchor.closest('.card, .set-card, section') || anchor.parentElement;
    if (!host || !host.parentElement) return;
    const card = document.createElement('div');
    card.id = 'vxUpdatePrivacyCard';
    card.style.cssText = 'margin:16px 0;padding:16px;border:1px solid var(--border,#e5e5e5);border-radius:12px';
    card.innerHTML = '<div class="r-t">Updates &amp; privacy</div>'
      + '<div class="r-d" id="vxUpdateStatus">Checking update status…</div>'
      + '<div style="display:flex;gap:8px;margin:10px 0">'
      + '<button id="vxCheckUpdates" type="button">Check for updates</button>'
      + '<button id="vxInstallUpdate" type="button" hidden>Restart to Update</button>'
      + '<button type="button" data-open-url="https://vertex.zemmind.com/privacy">Privacy Policy</button></div>'
      + '<div class="r-d">Vertex collects limited usage data to improve the app: your login info '
      + '(name, email, profile picture), which AI providers, models and MCP tools you use, how long '
      + 'you use Vertex, and chat titles only. Your API keys stay on this computer. Messages, attached '
      + 'or mentioned file content, and tool results are sent to the AI provider you choose, and MCP '
      + 'calls and their data go to the MCP service you connect.</div>';
    host.parentElement.insertBefore(card, host.nextSibling);
    const statusEl = card.querySelector('#vxUpdateStatus');
    const installBtn = card.querySelector('#vxInstallUpdate');
    const paint = (st, version) => {
      updateUiState = st || updateUiState;
      statusEl.textContent = updateStatusText(updateUiState, version);
      installBtn.hidden = !(updateUiState.status === 'downloaded'
        || (updateUiState.status === 'error' && updateUiState.errorKind === 'install'));
    };
    if (V.updates) {
      V.updates.state().then((r) => paint(r.state, r.version)).catch(() => paint(null));
      V.updates.onEvent((st) => paint(st));
      card.querySelector('#vxCheckUpdates').addEventListener('click', async () => {
        statusEl.textContent = 'Checking for updates…';
        try { const r = await V.updates.check(); paint(r.state, r.version); }
        catch (e) { statusEl.textContent = 'Update check failed: ' + errText(e); }
      });
      installBtn.addEventListener('click', () => V.updates.install().catch(() => {}));
    } else {
      statusEl.textContent = 'Updates are checked in the installed app.';
    }
  }
  new MutationObserver(() => injectUpdatePrivacyCard())
    .observe(document.body, { childList: true, subtree: true });


  /* Real app version; Unknown when it cannot be read. */
  (async () => {
    let version = '';
    try {
      const st = V.updates ? await V.updates.state() : null;
      if (st && st.version) version = st.version;
    } catch (e) { /* stays Unknown */ }
    if (version) window.__vertexAppVersion = version;
    const fill = () => {
      const el = document.querySelector('#appVersionVal');
      if (el) el.textContent = version || 'Unknown';
    };
    fill();
    new MutationObserver(fill).observe(document.body, { childList: true, subtree: true });
  })();

  document.addEventListener('click', async (ev)=>{
    if(ev.target.closest('#feedbackSend')){
      const t=document.querySelector('#feedbackText'); const comment=t?t.value.trim():'';
      if(!comment) return;
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
      try{ const conv=currentConvId?savedConv(currentConvId):null; let sel=null; try{sel=selectedProviderModel();}catch(e){} await V.chats.setMessageFeedback(currentConvId||'feedback', -1, null, comment, {chatTitle:conv?(conv.title||''):'Settings feedback',provider:sel?(sel.provider.name||sel.provider.id):'',model:sel?(sel.model.name||sel.model.id):''}); D.toast('Thanks — feedback sent'); if(D.renderSettingsPage) D.renderSettingsPage(D.state.settingsPage||'general'); }
      catch(e){ D.toast('Feedback could not be sent: ' + errText(e)); }
    }
    if(ev.target.closest('#deleteAccountBtn')){
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
      if(await window.__vertexConfirm('Delete account?', 'This permanently deletes your account data, chats, API keys and MCP connections from this computer. This cannot be undone.', 'Delete account', true)){
        if(!V.account || !V.account.delete){ D.toast('Account deletion is not available in this build — nothing was deleted.'); return; }
        const btn=ev.target.closest('#deleteAccountBtn');
        if(btn) btn.disabled=true;
        try{
          const res=await V.account.delete();
          if(res && res.ok===false) throw new Error(res.error||'Account deletion failed.');
          D.toast('Account deleted');
          location.reload();
        }catch(e){
          if(btn) btn.disabled=false;
          D.toast('Account could not be deleted: ' + errText(e));
        }
      }
    }
  }, true);

  loadState().finally(()=>{settingsLoaded=true;if(pendingSettingsFlush){pendingSettingsFlush=false;lastSettingsJson='';persistSettingsNow();}});
})();


'use strict';
/* Built-in Vertex agent tools, offered to the model alongside MCP tools.
   Read-only & planning tools run directly; write/edit/move/delete/terminal
   require the user's approval card (handled in main). Everything is
   confined to the selected project folder. */
const fs = require('fs');
const path = require('path');
const { readTree, readFile: readProjectFile, assertInside } = require('./files');

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif']);

const BUILTIN_TOOLS = [
  {
    name: 'plan_tasks', serverId: 'vertex', toolName: 'plan_tasks', builtin: true, needsApproval: false,
    description: 'Create or update a live step-by-step checklist in chat when the user gives multiple tasks or a multi-step request. Always send the full ordered list with status: "pending", "in_progress", "done", or "error". Work through each task one by one, updating this checklist as you finish each step.',
    inputSchema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Short clear task title' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'error'] },
            },
            required: ['title', 'status'],
          },
        },
      },
      required: ['tasks'],
    },
  },
  {
    name: 'run_terminal', serverId: 'vertex', toolName: 'run_terminal', builtin: true, needsApproval: true,
    description: 'Run a terminal command in the selected project folder OR anywhere on the user\'s computer by specifying an optional cwd (any command outside the project folder always asks the user for explicit permission first). Use this to install dependencies, build, test, diagnose environment issues, and start dev servers (set background=true for dev servers). If a healthy server is ALREADY running in that folder, Vertex returns ALREADY RUNNING instead of restarting it — pass restart=true ONLY if the user asked to restart, or pass a different --port (e.g. --port 5174) to run a second instance simultaneously. On Windows commands run in cmd.exe, so && works.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The shell command to run' },
        cwd: { type: 'string', description: 'Optional working directory path (relative to project or absolute anywhere on the computer). Leaving empty uses the project folder.' },
        background: { type: 'boolean', description: 'True for long-running dev servers' },
        restart: { type: 'boolean', description: 'Set true ONLY if the user explicitly asked to restart an already-running healthy server' },
      },
      required: ['command'],
    },
  },
  {
    name: 'stop_server', serverId: 'vertex', toolName: 'stop_server', builtin: true, needsApproval: false,
    description: 'Stop the running dev server(s) started by Vertex. Use when the user asks to stop/close the server.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'stop_terminal', serverId: 'vertex', toolName: 'stop_terminal', builtin: true, needsApproval: false,
    description: 'Stop ANY currently running terminal task, command, build, or dev server immediately. Use whenever the user asks to stop/cancel/kill what is running in the terminal.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'send_terminal_input', serverId: 'vertex', toolName: 'send_terminal_input', builtin: true, needsApproval: true,
    description: 'Send text input (e.g. "y", "n", or Enter) to a currently running interactive terminal process that is waiting for user confirmation/input.',
    inputSchema: { type: 'object', properties: { input: { type: 'string', description: 'Text to send to stdin (newline appended automatically)' } }, required: ['input'] },
  },
  {
    name: 'list_servers', serverId: 'vertex', toolName: 'list_servers', builtin: true, needsApproval: false,
    description: 'Scan and live-verify ALL running dev servers (both Vertex-managed servers and any active local dev ports like 3000, 5000, 5173, 5174, 8000, 8080). ALWAYS call this BEFORE starting a server to check if a server is already running!',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'connect_mcp', serverId: 'vertex', toolName: 'connect_mcp', builtin: true, needsApproval: false,
    description: 'Show a Connect card in chat so the user can connect an MCP server (e.g. notion, github, stripe, supabase, mongodb, firebase). Clicking opens the service login page; after Allow it connects and its tools become available. Use when the user asks to connect an MCP or a task needs one that is not connected.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'MCP id, lowercase, e.g. notion' } }, required: ['id'] },
  },
  {
    name: 'fetch_webpage', serverId: 'vertex', toolName: 'fetch_webpage', builtin: true, needsApproval: false,
    description: 'Fetch and inspect any live online website URL (http:// or https://), including its visual design system. Extracts title, meta/OpenGraph/theme-color tags, CSS variables, color palette, typography/fonts, header/nav structure, layout sections, headings, key links, and readable text content (or raw JSON for APIs). Works even without a project folder open. Use whenever the user shares a website link to inspect its design, layout, colors, or content.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full http:// or https:// URL of the website to inspect' },
        extractLinks: { type: 'boolean', description: 'If true, include extracted links from the page (default true)' },
      },
      required: ['url'],
    },
  },
  {
    name: 'read_file', serverId: 'vertex', toolName: 'read_file', builtin: true, needsApproval: false,
    description: 'Read a text or image file from the selected project folder (path relative to the project root). Optional startLine/endLine (1-based) to read a specific line range. If the file is an image, it is displayed directly in chat for the user.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        startLine: { type: 'integer', description: 'Optional 1-based starting line number' },
        endLine: { type: 'integer', description: 'Optional 1-based ending line number (inclusive)' },
      },
      required: ['path'],
    },
  },
  {
    name: 'show_image', serverId: 'vertex', toolName: 'show_image', builtin: true, needsApproval: false,
    description: 'Display an image file from the selected project folder directly inside the chat (with zoom preview and Reveal in Folder button). Use whenever the user asks to find, extract, show, or inspect an image/logo/icon/asset from project files.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Relative path to the image file in the project folder' } }, required: ['path'] },
  },
  {
    name: 'find_files', serverId: 'vertex', toolName: 'find_files', builtin: true, needsApproval: false,
    description: 'Find files in the selected project folder by filename substring, extension (e.g. "png", "tsx"), or set imagesOnly=true to list all image/asset files in the project.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional case-insensitive substring to match against file path/name' },
        extension: { type: 'string', description: 'Optional file extension without dot, e.g. png, svg, js' },
        imagesOnly: { type: 'boolean', description: 'If true, only return image files (png, jpg, jpeg, gif, webp, svg, ico, bmp, avif)' },
      },
    },
  },
  {
    name: 'list_files', serverId: 'vertex', toolName: 'list_files', builtin: true, needsApproval: false,
    description: 'List the file tree of the selected project folder.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Optional subfolder, relative to project root' } } },
  },
  {
    name: 'search_files', serverId: 'vertex', toolName: 'search_files', builtin: true, needsApproval: false,
    description: 'Search file contents in the selected project folder for a text query. Returns file:line matches.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'write_file', serverId: 'vertex', toolName: 'write_file', builtin: true, needsApproval: true,
    description: 'Create a new file or overwrite an existing file in the selected project folder with the full new content. The user approves first and sees a diff summary.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
  },
  {
    name: 'edit_file', serverId: 'vertex', toolName: 'edit_file', builtin: true, needsApproval: true,
    description: 'Replace an exact piece of text (oldText, must appear exactly once) with newText in a project file. Prefer this over write_file for small changes. The user approves first.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['path', 'oldText', 'newText'] },
  },
  {
    name: 'copy_or_move_file', serverId: 'vertex', toolName: 'copy_or_move_file', builtin: true, needsApproval: true,
    description: 'Copy, move, or rename a file (including images or binary assets) inside the selected project folder. Useful for extracting/copying assets to another folder.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Source file path relative to project root' },
        to: { type: 'string', description: 'Destination file path relative to project root' },
        mode: { type: 'string', enum: ['copy', 'move'], description: 'Whether to copy (default) or move/rename the file' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'delete_file', serverId: 'vertex', toolName: 'delete_file', builtin: true, needsApproval: true,
    description: 'Delete a file inside the selected project folder. The user approves first.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Relative path of the file to delete' } }, required: ['path'] },
  },
];

function isSecretPath(rel) {
  const base = path.basename(rel);
  return /^\.env($|\.)/.test(base) && !/example|sample|template/.test(base);
}
function diffText(rel, before, after) {
  const a = before ? before.replace(/\n$/, '').split('\n') : [];
  const b = after ? after.replace(/\n$/, '').split('\n') : [];
  const out = ['--- a/' + rel, '+++ b/' + rel];
  // Simple prefix/suffix trim diff — enough for a review preview.
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  for (let k = Math.max(0, i - 2); k < i; k++) out.push(' ' + a[k]);
  for (let k = i; k < a.length - j; k++) out.push('-' + a[k]);
  for (let k = i; k < b.length - j; k++) out.push('+' + b[k]);
  for (let k = a.length - j; k < Math.min(a.length, a.length - j + 2); k++) out.push(' ' + a[k]);
  return { diff: out.join('\n').slice(0, 8000), added: Math.max(0, b.length - j - i), removed: Math.max(0, a.length - j - i) };
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } })
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } });
}

function extractStylesheetUrls(html, finalUrl) {
  const src = String(html || '');
  const sheets = [];
  const googleFonts = [];
  const seen = new Set();
  const linkRe = /<link\s+([^>]+)>/gi;
  let m;
  while ((m = linkRe.exec(src)) !== null) {
    const attrs = m[1];
    const relM = attrs.match(/rel\s*=\s*["']([^"']+)["']/i);
    const hrefM = attrs.match(/href\s*=\s*["']([^"']+)["']/i);
    if (!relM || !hrefM) continue;
    if (!/\bstylesheet\b/i.test(relM[1])) continue;
    let abs = hrefM[1].trim();
    if (!abs || abs.startsWith('data:')) continue;
    try { abs = new URL(abs, finalUrl).href; } catch { continue; }
    if (seen.has(abs)) continue;
    seen.add(abs);
    if (/fonts\.googleapis\.com/i.test(abs)) {
      const famRe = /family=([^&:]+)/gi;
      let fm;
      while ((fm = famRe.exec(abs)) !== null) {
        const name = decodeURIComponent(fm[1].replace(/\+/g, ' ')).trim();
        if (name && !googleFonts.includes(name)) googleFonts.push(name);
      }
      continue;
    }
    if (!/(?:font-awesome|fontawesome|bootstrap-icons|remixicon|lucide|material-icons)/i.test(abs)) {
      sheets.push(abs);
    }
  }
  return { sheets: sheets.slice(0, 2), googleFonts: googleFonts.slice(0, 8) };
}

function extractCssDesignTokens(cssText, googleFonts = []) {
  const css = String(cssText || '');
  const vars = [];
  const seenVar = new Set();
  const varRe = /(--[a-z0-9_-]{2,48})\s*:\s*([^;}{]{1,90})/gi;
  let vm;
  while ((vm = varRe.exec(css)) !== null && vars.length < 28) {
    const k = vm[1].trim();
    const v = vm[2].replace(/\s+/g, ' ').trim();
    if (seenVar.has(k) || !v) continue;
    seenVar.add(k);
    vars.push(`${k}: ${v}`);
  }

  const colorCounts = new Map();
  const colorRe = /#[0-9a-f]{3,8}\b|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*[0-9.]+)?\s*\)|hsla?\(\s*\d{1,3}[^)]{0,36}\)/gi;
  let cm;
  while ((cm = colorRe.exec(css)) !== null) {
    const tok = cm[0].toLowerCase().replace(/\s+/g, '');
    colorCounts.set(tok, (colorCounts.get(tok) || 0) + 1);
  }
  const colors = [...colorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([tok]) => tok);

  const fonts = [...googleFonts];
  const fontRe = /font-family\s*:\s*([^;}{]{2,120})/gi;
  let fm;
  while ((fm = fontRe.exec(css)) !== null && fonts.length < 8) {
    const val = fm[1].replace(/!important/i, '').replace(/\s+/g, ' ').trim();
    if (val && !/^(inherit|initial|unset)$/i.test(val) && !fonts.includes(val)) fonts.push(val);
  }
  return { vars, colors, fonts };
}

function extractHtmlDetails(html, finalUrl, includeLinks = true, extraCss = '', googleFonts = []) {
  const src = String(html || '');
  const titleMatch = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const metas = {};
  const metaRe = /<meta\s+([^>]+)>/gi;
  let mm;
  while ((mm = metaRe.exec(src)) !== null) {
    const attrs = mm[1];
    const nameM = attrs.match(/(?:name|property)\s*=\s*["']([^"']+)["']/i);
    const contM = attrs.match(/content\s*=\s*["']([^"']*)["']/i);
    if (nameM && contM && contM[1].trim()) {
      const k = nameM[1].toLowerCase().trim();
      if (['description', 'keywords', 'author', 'theme-color', 'og:title', 'og:description', 'og:site_name', 'og:image', 'twitter:title', 'twitter:description'].includes(k)) {
        metas[k] = decodeHtmlEntities(contM[1]).replace(/\s+/g, ' ').trim();
      }
    }
  }

  // Extract inline <style> blocks + combine with any fetched external CSS for design-system inspection.
  let inlineCss = '';
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let sm;
  while ((sm = styleRe.exec(src)) !== null && inlineCss.length < 120000) {
    inlineCss += '\n' + sm[1];
  }
  const designTokens = extractCssDesignTokens(inlineCss + '\n' + String(extraCss || ''), googleFonts);

  // Extract header / nav structure (brand, nav items, CTA buttons).
  const navItems = [];
  const headerBlock = (src.match(/<header[^>]*>[\s\S]*?<\/header>/i) || src.match(/<nav[^>]*>[\s\S]*?<\/nav>/i) || [])[0] || '';
  if (headerBlock) {
    const itemRe = /<(a|button)[^>]*>([\s\S]*?)<\/\1>/gi;
    let im;
    const seenNav = new Set();
    while ((im = itemRe.exec(headerBlock)) !== null && navItems.length < 16) {
      const txt = decodeHtmlEntities(im[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 50);
      if (txt && !seenNav.has(txt.toLowerCase())) {
        seenNav.add(txt.toLowerCase());
        navItems.push(im[1].toLowerCase() === 'button' ? `[CTA: ${txt}]` : txt);
      }
    }
  }

  // Detect major semantic layout landmarks/sections.
  const sections = [];
  const secRe = /<(header|nav|main|section|article|aside|footer)([^>]*)>/gi;
  let secm;
  while ((secm = secRe.exec(src)) !== null && sections.length < 20) {
    const tag = secm[1].toLowerCase();
    const idM = secm[2].match(/\bid\s*=\s*["']([^"']+)["']/i);
    const clsM = secm[2].match(/\bclass\s*=\s*["']([^"']+)["']/i);
    const label = idM ? `#${idM[1]}` : (clsM ? `.${clsM[1].trim().split(/\s+/).slice(0, 2).join('.')}` : '');
    sections.push(label ? `<${tag} ${label}>` : `<${tag}>`);
  }

  const headings = [];
  const headRe = /<(h[1-3])[^>]*>([\s\S]*?)<\/\1>/gi;
  let hm;
  while ((hm = headRe.exec(src)) !== null && headings.length < 30) {
    const txt = decodeHtmlEntities(hm[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (txt) headings.push(`${hm[1].toUpperCase()}: ${txt.slice(0, 140)}`);
  }

  const links = [];
  if (includeLinks) {
    const seen = new Set();
    const linkRe = /<a\s+[^>]*href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let lm;
    while ((lm = linkRe.exec(src)) !== null && links.length < 40) {
      const rawHref = lm[1].trim();
      if (/^(javascript|mailto|tel|data):/i.test(rawHref)) continue;
      let abs = rawHref;
      try { abs = new URL(rawHref, finalUrl).href; } catch { /* keep raw */ }
      if (seen.has(abs)) continue;
      seen.add(abs);
      const label = decodeHtmlEntities(lm[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 80);
      links.push(label ? `${label} -> ${abs}` : abs);
    }
  }

  const cleaned = src
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|canvas|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const bodyText = decodeHtmlEntities(cleaned)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 20000);

  const out = [`URL: ${finalUrl}`];
  if (title) out.push(`Title: ${title}`);
  if (metas.description || metas['og:description']) out.push(`Description: ${metas.description || metas['og:description']}`);
  if (metas['og:site_name']) out.push(`Site: ${metas['og:site_name']}`);
  if (metas['og:image']) out.push(`Image: ${metas['og:image']}`);

  // Visual & Design System section so Vertex can inspect real colors, fonts, nav & layout of live websites.
  const designLines = [];
  if (metas['theme-color']) designLines.push(`Theme Color: ${metas['theme-color']}`);
  if (designTokens.fonts.length) designLines.push(`Fonts: ${designTokens.fonts.join(' | ')}`);
  if (designTokens.colors.length) designLines.push(`Palette: ${designTokens.colors.join(', ')}`);
  if (designTokens.vars.length) designLines.push(`CSS Variables:\n  ${designTokens.vars.join('\n  ')}`);
  if (navItems.length) designLines.push(`Header / Nav Items: ${navItems.join(' · ')}`);
  if (sections.length) designLines.push(`Layout Landmarks: ${sections.join(' -> ')}`);
  if (designLines.length) out.push('\nVisual & Design System:\n' + designLines.join('\n'));

  if (headings.length) out.push('\nHeadings:\n' + headings.join('\n'));
  if (bodyText) out.push('\nPage Content:\n' + bodyText);
  if (links.length) out.push('\nKey Links:\n' + links.join('\n'));
  return { title, text: out.join('\n').slice(0, 32000), design: designTokens };
}

async function fetchWebpage(rawUrl, extractLinks = true, fetchImpl = fetch) {
  let u = String(rawUrl || '').trim();
  if (!u) throw new Error('url is required');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  let parsed;
  try { parsed = new URL(u); } catch { throw new Error('Invalid URL: ' + rawUrl); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  let res;
  try {
    res = await fetchImpl(parsed.href, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i.test(parsed.hostname);
    if (isLocal) {
      throw new Error(`Local server at ${parsed.href} is NOT running or refused connection (${e && e.code ? e.code : 'connection refused'}). Check terminal logs and start/fix the server.`);
    }
    throw new Error('No internet connection or website unreachable (' + parsed.hostname + '). Check your internet and URL.');
  }
  if (!res.ok) {
    throw new Error(`Website returned HTTP ${res.status} ${res.statusText || ''} for ${parsed.href}`);
  }
  const ct = String(res.headers && res.headers.get ? res.headers.get('content-type') : '').toLowerCase();
  const raw = await res.text();
  const finalUrl = res.url || parsed.href;
  if (ct.includes('json')) {
    return {
      text: `URL: ${finalUrl}\nContent-Type: ${ct}\n\n${raw.slice(0, 28000)}`,
      meta: { kind: 'web', verb: 'Inspected', url: finalUrl, host: parsed.hostname, title: '' },
    };
  }
  if (ct.includes('html') || /<html|<head|<body|<!doctype/i.test(raw.slice(0, 500))) {
    // Best-effort fetch of primary external stylesheet so Vertex sees real CSS variables, palette & fonts.
    const { sheets, googleFonts } = extractStylesheetUrls(raw, finalUrl);
    let extraCss = '';
    for (const sheetUrl of sheets.slice(0, 1)) {
      try {
        const cssRes = await fetchImpl(sheetUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/css,*/*;q=0.1' },
          signal: AbortSignal.timeout(7000),
        });
        if (cssRes && cssRes.ok) {
          extraCss = (await cssRes.text()).slice(0, 160000);
        }
      } catch { /* best-effort only */ }
    }
    const info = extractHtmlDetails(raw, finalUrl, extractLinks !== false, extraCss, googleFonts);
    return {
      text: info.text,
      meta: { kind: 'web', verb: 'Inspected', url: finalUrl, host: parsed.hostname, title: info.title || parsed.hostname },
    };
  }
  return {
    text: `URL: ${finalUrl}\nContent-Type: ${ct || 'text/plain'}\n\n${raw.slice(0, 28000)}`,
    meta: { kind: 'web', verb: 'Inspected', url: finalUrl, host: parsed.hostname, title: parsed.hostname },
  };
}

function createBuiltinExecutor({ getRoot, homeDir, onOutput, terminal, signal, onServer, onPlan, fetchImpl }) {
  if (!terminal) {
    const { createTerminal } = require('./terminal');
    terminal = createTerminal({ getRoot, homeDir });
  }
  function rootOrThrow() {
    const root = getRoot();
    if (!root) throw new Error('No project folder is selected. Ask the user to open a project folder first.');
    return root;
  }
  function resolveIn(rel) {
    const root = rootOrThrow();
    const full = path.join(root, String(rel || ''));
    assertInside(root, full);
    return { root, full, rel: path.relative(root, full).split(path.sep).join('/') };
  }

  function loadImagePreview(relPath) {
    const { root, full, rel } = resolveIn(relPath);
    if (isSecretPath(rel)) throw new Error('Refusing to read a secrets file (' + rel + ').');
    const f = readProjectFile(root, rel);
    if (f.kind !== 'image') throw new Error(rel + ' is not an image file.');
    const ext = (rel.split('.').pop() || '').toLowerCase();
    let svgText = '';
    if (ext === 'svg') {
      try { svgText = '\nSVG source:\n' + fs.readFileSync(full, 'utf8').slice(0, 4000); } catch { /* ignore */ }
    }
    return {
      text: `Displayed image ${rel} (${ext.toUpperCase()}, ${f.size} bytes) directly in chat.${svgText}`,
      image: { path: rel, fullPath: full, dataUrl: f.dataUrl, size: f.size, ext },
    };
  }

  async function runTerminal(command, background, rawCwd, forceRestart = false) {
    const { isServerCommand, parseRequestedPort } = require('./terminal');
    let resolvedCwd = undefined;
    if (rawCwd && String(rawCwd).trim()) {
      const root = getRoot && getRoot();
      const candidate = String(rawCwd).trim();
      resolvedCwd = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(root || homeDir || process.cwd(), candidate);
    }
    if (terminal && (background || isServerCommand(command))) {
      // Smart already-running server guard: if a healthy server is ALREADY running in this exact folder
      // and the user did NOT ask for a restart or a different port, report it cleanly instead of duplicating/killing it!
      if (!forceRestart && terminal.verifyServers) {
        const targetCwd = path.resolve(resolvedCwd || (terminal.currentCwd ? terminal.currentCwd() : (getRoot && getRoot()) || process.cwd()));
        const reqPort = parseRequestedPort(command);
        const activeList = await terminal.verifyServers();
        const existing = activeList.find((s) => s.alive && s.healthy && path.resolve(s.cwd || '') === targetCwd);
        if (existing && (!reqPort || reqPort === existing.port)) {
          const nextPort = (existing.port || 5173) + 1;
          return {
            text: `ALREADY RUNNING (VERIFIED LIVE): A healthy dev server is ALREADY running in ${existing.cwd} at ${existing.expUrl || existing.url} (${existing.httpStatus ? 'HTTP ' + existing.httpStatus : 'TCP OK'}, id ${existing.id}).\n`
              + `Do NOT start a duplicate server. Inform the user clearly that the server is already running at ${existing.expUrl || existing.url}, and ask if they want to run an additional server on another port (e.g. port ${nextPort}) or restart this one.`,
            server: existing,
          };
        }
      }
      const res = await terminal.startServer(String(command), {
        source: 'ai',
        cwd: resolvedCwd,
        signal,
        onOutput,
        onProgress: (srv) => { if (onServer) onServer({ ok: true, ...srv }); },
      });
      if (onServer) onServer(res);
      if (res.pageBroken || (res.httpStatus && res.httpStatus >= 400)) {
        const tail = (res.output || '').trim().slice(-4000) || '(no output)';
        return {
          text: `SERVER PAGE BROKEN — HTTP ${res.httpStatus} at ${res.url || 'localhost'} (cwd ${res.cwd}).\n`
            + `The server process started, BUT opening ${res.url || 'the URL'} returns HTTP ${res.httpStatus} (page NOT working)!\n`
            + `Common causes:\n`
            + `- For Vite: index.html MUST be at the frontend root (e.g. frontend/index.html with <script type="module" src="/src/main.jsx">), NOT inside public/index.html, and vite.config.js must be in frontend/.\n`
            + `- For Express/Node: missing GET "/" route handler.\n`
            + `DO NOT tell the user the server is working! Inspect the files, fix the HTTP ${res.httpStatus} root cause, restart the server, and confirm HTTP 200 OK.\n\nRecent terminal output:\n${tail}`,
          isError: true,
          server: res,
        };
      }
      if (!res.ok || res.exited) {
        const tail = (res.output || '').trim().slice(-6000) || '(no output)';
        return {
          text: `SERVER FAILED / EXITED (exit code ${res.exitCode ?? 'unknown'}) in ${res.cwd}.\n${res.note ? res.note + '\n' : ''}DO NOT tell the user the server is running — diagnose and fix the error below, then restart and verify:\n\n${tail}`,
          isError: true,
          server: res,
        };
      }
      const lines = [];
      if (res.verified) {
        const statusTag = res.httpStatus ? `HTTP ${res.httpStatus}` : 'TCP port open';
        lines.push(`VERIFIED LIVE: Dev server is running and responding (${statusTag}) in background (id ${res.id}) in ${res.cwd}.`);
      } else {
        lines.push(`UNVERIFIED: Dev server process started (id ${res.id}) in ${res.cwd}, but live HTTP/TCP port verification did NOT confirm a response yet (${res.verifyError || 'port not responding'}).`);
      }
      if (res.stoppedPrevious && res.stoppedPrevious.length) lines.push('Restarted previous instance: ' + res.stoppedPrevious.join(', '));
      if (res.url) lines.push('Local URL: ' + res.url);
      if (res.expUrl) lines.push('Expo Go Mobile URL (QR code shown live in chat): ' + res.expUrl);
      if (res.note) lines.push(res.note);
      const tail = (res.output || '').trim().split(/\r?\n/).slice(-12).join('\n');
      if (tail) lines.push('\nRecent terminal output:\n' + tail);
      if (res.verified) {
        lines.push('\nServer is verified alive and stays running in background after your reply. Share the verified URL with the user. Do NOT restart it.');
      } else {
        lines.push('\nIMPORTANT: Do NOT claim the server is working yet — call list_servers or fetch_webpage on the URL to verify it is actually responding, or fix any error shown in the terminal output.');
      }
      return { text: lines.join('\n'), server: res };
    }
    if (terminal) {
      const res = await terminal.run(String(command), { onOutput, signal, source: 'ai', cwd: resolvedCwd });
      const body = (res.output || '').trim() ? res.output.slice(-20000) : '(no output)';
      const extras = [];
      if (res.links && res.links.length) extras.push('Links found in terminal output (share relevant links with the user): ' + res.links.join(', '));
      if (res.prompt) extras.push('Terminal prompt / demand detected (inform the user clearly and act per their condition): ' + res.prompt);
      return { text: `Exit code ${res.code} · cwd ${res.cwd}\n${body}` + (extras.length ? '\n\n' + extras.join('\n') : ''), isError: res.code !== 0 };
    }
    return { text: 'Terminal unavailable.', isError: true };
  }

  async function execute(name, args = {}) {
    try {
      switch (name) {
        case 'plan_tasks': {
          const tasks = Array.isArray(args.tasks)
            ? args.tasks
              .filter((t) => t && t.title)
              .slice(0, 15)
              .map((t) => ({
                title: String(t.title).slice(0, 140),
                status: ['pending', 'in_progress', 'done', 'error'].includes(t.status) ? t.status : 'pending',
              }))
            : [];
          if (onPlan) onPlan(tasks);
          return { text: `Task checklist updated (${tasks.length} tasks). Continue executing the next in_progress/pending task.`, plan: tasks };
        }
        case 'run_terminal': {
          if (!args.command) throw new Error('command is required');
          return await runTerminal(String(args.command), !!args.background, args.cwd, !!args.restart);
        }
        case 'stop_server': {
          if (!terminal) return { text: 'No server manager.', isError: true };
          const res = await terminal.stopServer();
          if (res.failed && res.failed.length) {
            return { text: 'Could not stop server (process still running): ' + res.failed.join(', ') + (res.stopped.length ? '\nStopped: ' + res.stopped.join(', ') : ''), isError: true };
          }
          return { text: res.stopped.length ? 'Stopped server: ' + res.stopped.join(', ') : 'No dev server was running.' };
        }
        case 'stop_terminal': {
          if (!terminal) return { text: 'No terminal manager.', isError: true };
          const res = terminal.stopAll ? await terminal.stopAll() : { stoppedCommand: false, stoppedServers: (await terminal.stopServer()).stopped };
          const parts = [];
          if (res.stoppedCommand) parts.push('running terminal command');
          if (res.stoppedServers && res.stoppedServers.length) parts.push('server(s): ' + res.stoppedServers.join(', '));
          const failed = [...(res.failedServers || []), ...(res.failedCommand ? ['running terminal command'] : [])];
          if (failed.length) {
            return { text: 'Could not stop (still running): ' + failed.join(', ') + (parts.length ? '\nStopped ' + parts.join(' and ') + '.' : ''), isError: true };
          }
          return { text: parts.length ? 'Stopped ' + parts.join(' and ') + '.' : 'Nothing was running in the terminal.' };
        }
        case 'send_terminal_input': {
          if (!terminal || !terminal.sendInput) return { text: 'No interactive terminal process available.', isError: true };
          const ok = terminal.sendInput(args.input == null ? '' : String(args.input));
          return ok
            ? { text: 'Sent input to running terminal process.' }
            : { text: 'No running terminal process is accepting input right now.', isError: true };
        }
        case 'list_servers': {
          if (!terminal) return { text: 'No dev server is running.' };
          const list = terminal.verifyServers ? await terminal.verifyServers() : terminal.listServers();
          const managedPorts = new Set(list.map((x) => x.port).filter(Boolean));
          const scanned = terminal.scanLocalPorts ? (await terminal.scanLocalPorts()).filter((p) => !managedPorts.has(p.port)) : [];
          if (!list.length && !scanned.length) return { text: 'No dev server is currently running (managed or on standard local ports 3000/3001/4000/5000/5173/5174/8000/8080/8081).' };
          const parts = [];
          if (list.length) {
            parts.push('Vertex-managed running servers:\n' + list.map((x) => {
              const state = x.alive === false ? 'EXITED/STOPPED'
                : (x.httpStatus && x.httpStatus >= 400) ? `BROKEN PAGE (HTTP ${x.httpStatus} — MUST FIX!)`
                : x.healthy ? `VERIFIED LIVE (${x.httpStatus ? 'HTTP ' + x.httpStatus : 'TCP OK'})`
                : `ALIVE BUT UNREACHABLE (${x.verifyError || 'port not responding'})`;
              return `[${x.id}] ${x.command} — ${state} — ${x.expUrl || x.url || 'no URL'} (cwd ${x.cwd})`
                + (x.recentOutput ? '\n  Recent logs:\n  ' + x.recentOutput.split('\n').slice(-6).join('\n  ') : '');
            }).join('\n\n'));
          }
          if (scanned.length) {
            parts.push('Other active local dev ports detected on this machine:\n' + scanned.map((p) =>
              `Port ${p.port} — ${p.healthy ? 'LIVE (HTTP ' + (p.httpStatus || 'OK') + ')' : (p.httpStatus ? 'OPEN BUT HTTP ' + p.httpStatus + ' (not healthy)' : 'TCP OPEN ONLY (HTTP not verified)')} — ${p.url}`).join('\n'));
          }
          return { text: parts.join('\n\n') };
        }
        case 'connect_mcp': {
          return { text: 'Connect card shown for MCP: ' + String(args.id || ''), connectMcp: String(args.id || '').toLowerCase() };
        }
        case 'show_image': {
          if (!args.path) throw new Error('path is required');
          return loadImagePreview(args.path);
        }
        case 'find_files': {
          const root = rootOrThrow();
          const q = String(args.query || '').trim().toLowerCase();
          const extFilter = String(args.extension || '').trim().toLowerCase().replace(/^\./, '');
          const imagesOnly = !!args.imagesOnly;
          const matches = [];
          const walk = (nodes) => {
            for (const n of nodes) {
              if (matches.length >= 200) return;
              if (n.dir) { walk(n.children || []); continue; }
              if (isSecretPath(n.path)) continue;
              const ext = (n.name.split('.').pop() || '').toLowerCase();
              if (imagesOnly && !IMAGE_EXT.has(ext)) continue;
              if (extFilter && ext !== extFilter) continue;
              if (q && !n.path.toLowerCase().includes(q)) continue;
              matches.push(n.path);
            }
          };
          walk(readTree(root, 8, 5000));
          return { text: matches.length ? matches.join('\n') : 'No matching files found.' };
        }
        case 'fetch_webpage': {
          return await fetchWebpage(args.url, args.extractLinks !== false, fetchImpl || fetch);
        }
        case 'read_file': {
          const { full, rel } = resolveIn(args.path);
          if (isSecretPath(rel)) throw new Error('Refusing to read a secrets file (' + rel + ').');
          const ext = (rel.split('.').pop() || '').toLowerCase();
          if (IMAGE_EXT.has(ext)) {
            const imgRes = loadImagePreview(rel);
            imgRes.meta = { kind: 'file', verb: 'Analyzed', path: rel };
            return imgRes;
          }
          if (ext === 'pdf' || ext === 'docx') {
            const parsed = readProjectFile(rootOrThrow(), rel);
            if (parsed.text && parsed.text.trim()) {
              return { text: parsed.text.slice(0, 60000), meta: { kind: 'file', verb: 'Analyzed', path: rel } };
            }
            return { text: `${rel} (${ext.toUpperCase()}, ${parsed.size} bytes) had no plain extractable text — ask the user to attach it directly or mention it with @${rel} so the multimodal model can read its pages.`, meta: { kind: 'file', verb: 'Analyzed', path: rel } };
          }
          const stat = fs.statSync(full);
          if (!stat.isFile()) throw new Error(rel + ' is not a file.');
          if (stat.size > 512 * 1024) throw new Error(rel + ' is too large to read (' + stat.size + ' bytes).');
          const buf = fs.readFileSync(full);
          if (buf.includes(0)) throw new Error(rel + ' is a binary file.');
          const fullText = buf.toString('utf8');
          const allLines = fullText.split('\n');
          const totalLines = allLines.length;
          const start = Math.max(1, Number(args.startLine) || 1);
          const end = Math.min(totalLines, Number(args.endLine) || totalLines);
          const sliced = (args.startLine || args.endLine)
            ? allLines.slice(start - 1, end).join('\n')
            : fullText;
          return {
            text: sliced.slice(0, 100000),
            meta: { kind: 'file', verb: 'Analyzed', path: rel, startLine: start, endLine: end, totalLines },
          };
        }
        case 'list_files': {
          const { full } = resolveIn(args.path || '.');
          const lines = [];
          const walk = (nodes, depth) => {
            for (const n of nodes) {
              lines.push('  '.repeat(depth) + n.name + (n.dir ? '/' : ''));
              if (n.children) walk(n.children, depth + 1);
              if (lines.length > 500) return;
            }
          };
          walk(readTree(full), 0);
          return { text: lines.join('\n') || '(empty folder)' };
        }
        case 'search_files': {
          const root = rootOrThrow();
          const q = String(args.query || '');
          if (!q) throw new Error('query is required');
          const hits = [];
          const walk = (nodes) => {
            for (const n of nodes) {
              if (hits.length >= 100) return;
              if (n.dir) { walk(n.children || []); continue; }
              if (isSecretPath(n.path)) continue;
              try {
                const full = path.join(root, n.path);
                if (fs.statSync(full).size > 512 * 1024) continue;
                const text = fs.readFileSync(full, 'utf8');
                text.split('\n').forEach((line, idx) => {
                  if (line.includes(q) && hits.length < 100) hits.push(`${n.path}:${idx + 1}: ${line.trim().slice(0, 200)}`);
                });
              } catch { /* binary/unreadable */ }
            }
          };
          walk(readTree(root));
          return { text: hits.join('\n') || 'No matches for: ' + q };
        }
        case 'write_file': {
          const { full, rel } = resolveIn(args.path);
          if (isSecretPath(rel)) throw new Error('Refusing to write a secrets file (' + rel + ').');
          const existed = fs.existsSync(full);
          const before = existed ? fs.readFileSync(full, 'utf8') : '';
          const after = String(args.content ?? '');
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, after);
          const d = diffText(rel, before, after);
          return {
            text: `Wrote ${rel} (+${d.added} -${d.removed})`,
            change: { path: rel, added: d.added, removed: d.removed, diff: d.diff, before: existed ? before : null, existed },
            meta: { kind: 'file', verb: existed ? 'Edited' : 'Created', path: rel, added: d.added, removed: d.removed },
          };
        }
        case 'edit_file': {
          const { full, rel } = resolveIn(args.path);
          if (isSecretPath(rel)) throw new Error('Refusing to edit a secrets file (' + rel + ').');
          const before = fs.readFileSync(full, 'utf8');
          const oldText = String(args.oldText ?? '');
          const count = oldText ? before.split(oldText).length - 1 : 0;
          if (count !== 1) throw new Error(`oldText must appear exactly once in ${rel} (found ${count}). Read the file and retry with more context.`);
          const after = before.replace(oldText, String(args.newText ?? ''));
          fs.writeFileSync(full, after);
          const d = diffText(rel, before, after);
          const startLine = before.slice(0, before.indexOf(oldText)).split('\n').length;
          const endLine = startLine + Math.max(0, String(args.newText ?? '').split('\n').length - 1);
          return {
            text: `Edited ${rel} (+${d.added} -${d.removed})`,
            change: { path: rel, added: d.added, removed: d.removed, diff: d.diff, before, existed: true },
            meta: { kind: 'file', verb: 'Edited', path: rel, startLine, endLine, added: d.added, removed: d.removed },
          };
        }
        case 'copy_or_move_file': {
          if (!args.from || !args.to) throw new Error('from and to are required');
          const src = resolveIn(args.from);
          const dst = resolveIn(args.to);
          if (isSecretPath(src.rel) || isSecretPath(dst.rel)) throw new Error('Refusing to copy/move a secrets file.');
          if (!fs.existsSync(src.full) || !fs.statSync(src.full).isFile()) throw new Error(src.rel + ' does not exist or is not a file.');
          fs.mkdirSync(path.dirname(dst.full), { recursive: true });
          const mode = args.mode === 'move' ? 'move' : 'copy';
          if (mode === 'move') fs.renameSync(src.full, dst.full);
          else fs.copyFileSync(src.full, dst.full);
          const ext = (dst.rel.split('.').pop() || '').toLowerCase();
          let image;
          if (IMAGE_EXT.has(ext)) {
            try { image = loadImagePreview(dst.rel).image; } catch { /* optional */ }
          }
          return { text: `${mode === 'move' ? 'Moved' : 'Copied'} ${src.rel} -> ${dst.rel}`, ...(image ? { image } : {}) };
        }
        case 'delete_file': {
          if (!args.path) throw new Error('path is required');
          const { full, rel } = resolveIn(args.path);
          if (isSecretPath(rel)) throw new Error('Refusing to delete a secrets file (' + rel + ').');
          if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error(rel + ' does not exist or is not a file.');
          let before = null;
          let change;
          try {
            const st = fs.statSync(full);
            if (st.size <= 512 * 1024) {
              const buf = fs.readFileSync(full);
              if (!buf.includes(0)) {
                before = buf.toString('utf8');
                const d = diffText(rel, before, '');
                change = { path: rel, added: 0, removed: d.removed, diff: d.diff, before, existed: true };
              }
            }
          } catch { /* binary/unreadable */ }
          fs.unlinkSync(full);
          return {
            text: `Deleted ${rel}`,
            ...(change ? { change } : {}),
            meta: { kind: 'file', verb: 'Deleted', path: rel, added: 0, removed: change ? change.removed : 0 },
          };
        }
        default:
          return { text: 'Unknown tool: ' + name, isError: true };
      }
    } catch (e) {
      return { text: String(e.message || e), isError: true };
    }
  }

  return { execute };
}

function normalizePermissionPreset(preset) {
  const p = String(preset || '').trim().toLowerCase();
  if (p === 'turbo') return 'Turbo';
  if (p === 'auto') return 'Auto';
  if (p === 'request review' || p === 'cautious' || p === 'ask every time' || p === 'ask') return 'Request Review';
  if (p === 'default' || p === 'balanced') return 'Default';
  // Unknown/missing/corrupt preset must NEVER silently become Turbo
  // (allow-everything). Safest: ask before every tool.
  return 'Request Review';
}

function defaultToolPermissionsForPreset(preset) {
  const p = normalizePermissionPreset(preset);
  if (p === 'Turbo') return { read: 'Allow', edit: 'Allow', term: 'Allow', del: 'Allow' };
  if (p === 'Auto') return { read: 'Allow', edit: 'Allow', term: 'Allow', del: 'Ask' };
  if (p === 'Request Review') return { read: 'Ask', edit: 'Ask', term: 'Ask', del: 'Ask' };
  return { read: 'Allow', edit: 'Ask', term: 'Ask', del: 'Ask' };
}

function isDestructiveCommand(cmd) {
  const s = String(cmd || '');
  return /\b(rm\s+-[^\n]*r[^\n]*f|rm\s+-rf|rmdir\s+\/s|del\s+\/[fqsp]|rd\s+\/s|format\s+[a-z]:|shutdown\b|reboot\b|git\s+push\s+[^\n]*--force|git\s+reset\s+--hard|git\s+clean\s+-[^\n]*f|drop\s+(database|table)|truncate\s+table|remove-item\s+[^\n]*-recurse)\b/i.test(s);
}

function toolPermissionCategory(tool) {
  if (!tool || !tool.builtin) return 'mcp';
  const n = tool.toolName || tool.name || '';
  if (n === 'plan_tasks' || n === 'connect_mcp') return 'internal';
  if (['read_file', 'list_files', 'find_files', 'search_files', 'show_image', 'list_servers', 'fetch_webpage'].includes(n)) return 'read';
  if (['write_file', 'edit_file', 'copy_or_move_file'].includes(n)) return 'edit';
  if (['run_terminal', 'send_terminal_input'].includes(n)) return 'term';
  if (['stop_server', 'stop_terminal'].includes(n)) return 'stop';
  if (n === 'delete_file') return 'del';
  return 'mcp';
}

function isCommandOutsideProject(projectRoot, args = {}) {
  const root = projectRoot ? path.resolve(projectRoot) : null;
  const rawCwd = args && args.cwd ? String(args.cwd).trim() : '';
  if (rawCwd) {
    if (!root) return true;
    const resolved = path.isAbsolute(rawCwd) ? path.resolve(rawCwd) : path.resolve(root, rawCwd);
    const rel = path.relative(root, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
  }
  const cmd = String((args && args.command) || '');
  if (!root && cmd) return true;
  // Detect commands targeting system/external paths outside the project folder
  if (/(?:^|\s|["'])(?:[A-Za-z]:\\|\/etc\/|\/usr\/|\/var\/|~\/|%USERPROFILE%|%APPDATA%|%LOCALAPPDATA%|\$HOME)/i.test(cmd)) {
    if (!root) return true;
    const driveRefs = cmd.match(/[A-Za-z]:\\[^\s"'&|;]+/g) || [];
    for (const ref of driveRefs) {
      const rel = path.relative(root, path.resolve(ref));
      if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
    }
    if (/(?:^|\s)(?:\/etc\/|\/usr\/|\/var\/|~\/|%USERPROFILE%|%APPDATA%|%LOCALAPPDATA%|\$HOME)/i.test(cmd)) return true;
  }
  if (/\bcd\s+(?:\/d\s+)?(?:"[^"]*\.\.[^"]*"|'[^']*\.\.[^']*'|\S*\.\.\S*)/i.test(cmd)) return true;
  return false;
}

function resolveToolPermission(tool, settings = {}, args = {}, projectRoot = undefined) {
  const cat = toolPermissionCategory(tool);
  if (cat === 'internal') return 'allow';
  const preset = normalizePermissionPreset(settings && settings.preset);
  const tp = (settings && settings.toolPermissions) || {};
  const explicit = (key) => {
    const v = String(tp[key] || '').toLowerCase();
    return v === 'allow' || v === 'ask' || v === 'deny' ? v : null;
  };
  if (cat === 'stop') {
    if (explicit('term') === 'deny') return 'deny';
    return preset === 'Request Review' ? 'ask' : 'allow';
  }
  if (cat === 'mcp') {
    return (preset === 'Turbo' || preset === 'Auto') ? 'allow' : 'ask';
  }
  const override = explicit(cat);
  if (override === 'deny') return 'deny';
  if (preset === 'Request Review') return 'ask';
  if (preset === 'Turbo' && !(cat === 'term' && projectRoot !== undefined && isCommandOutsideProject(projectRoot, args))) return 'allow';
  // System-wide terminal safety: commands running outside the selected project folder ALWAYS ask permission first!
  if (cat === 'term' && projectRoot !== undefined && isCommandOutsideProject(projectRoot, args)) {
    return 'ask';
  }
  if (preset === 'Auto' && cat === 'term' && isDestructiveCommand(args && args.command)) {
    return 'ask';
  }
  if (override) return override;
  const defaults = defaultToolPermissionsForPreset(preset);
  return String(defaults[cat] || 'ask').toLowerCase();
}

module.exports = {
  BUILTIN_TOOLS,
  createBuiltinExecutor,
  fetchWebpage,
  diffText,
  normalizePermissionPreset,
  defaultToolPermissionsForPreset,
  isDestructiveCommand,
  isCommandOutsideProject,
  resolveToolPermission,
};

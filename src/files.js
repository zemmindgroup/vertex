'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif']);
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
  avif: 'image/avif', pdf: 'application/pdf',
};

function assertInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Path is outside the project folder.');
}

function decodePdfLiteral(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\' && i + 1 < str.length) {
      const next = str[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (next === '\\' || next === '(' || next === ')') out += next;
      else if (/[0-7]/.test(next)) {
        let oct = next;
        while (oct.length < 3 && i + 1 < str.length && /[0-7]/.test(str[i + 1])) oct += str[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else if (next === '\r' || next === '\n') {
        if (next === '\r' && str[i + 1] === '\n') i++;
      } else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

function decodePdfHex(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 ? clean + '0' : clean;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.toString('latin1');
}

function extractTextFromPdfContent(content) {
  const chunks = [];
  const btBlocks = content.match(/BT[\s\S]*?ET/g) || [content];
  for (const block of btBlocks) {
    let line = '';
    const tokenRe = /\(((?:\\.|[^\\()])*)\)\s*Tj|\[((?:\\.|[^\]])*?)\]\s*TJ|<([0-9A-Fa-f\s]+)>\s*Tj|\b(T\*|Td|TD|')\b/g;
    let m;
    while ((m = tokenRe.exec(block)) !== null) {
      if (m[1] !== undefined) {
        line += decodePdfLiteral(m[1]);
      } else if (m[2] !== undefined) {
        const arrRe = /\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g;
        let am;
        while ((am = arrRe.exec(m[2])) !== null) {
          if (am[1] !== undefined) line += decodePdfLiteral(am[1]);
          else if (am[2] !== undefined) line += decodePdfHex(am[2]);
          else if (am[3] !== undefined && Number(am[3]) < -140) line += ' ';
        }
      } else if (m[3] !== undefined) {
        line += decodePdfHex(m[3]);
      } else if (m[4]) {
        if (line.trim()) chunks.push(line.trim());
        line = '';
      }
    }
    if (line.trim()) chunks.push(line.trim());
  }
  return chunks.join('\n');
}

function extractPdfText(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return '';
  const latin = buf.toString('latin1');
  const parts = [];
  // Scan PDF stream ... endstream sections (both uncompressed and FlateDecode).
  let pos = 0;
  while (pos < latin.length) {
    const sIdx = latin.indexOf('stream', pos);
    if (sIdx < 0) break;
    let start = sIdx + 6;
    if (latin[start] === '\r' && latin[start + 1] === '\n') start += 2;
    else if (latin[start] === '\n' || latin[start] === '\r') start += 1;
    const eIdx = latin.indexOf('endstream', start);
    if (eIdx < 0) break;
    const header = latin.slice(Math.max(0, sIdx - 400), sIdx);
    const raw = buf.subarray(start, eIdx);
    let decoded = null;
    if (/\/FlateDecode\b/.test(header)) {
      try { decoded = zlib.inflateSync(raw).toString('latin1'); }
      catch {
        try { decoded = zlib.inflateRawSync(raw).toString('latin1'); } catch { decoded = null; }
      }
    } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(header)) {
      decoded = raw.toString('latin1');
    }
    if (decoded && /Tj|TJ/.test(decoded)) {
      const txt = extractTextFromPdfContent(decoded);
      if (txt.trim()) parts.push(txt.trim());
    }
    pos = eIdx + 9;
  }
  const combined = parts.join('\n\n')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return combined.slice(0, 80000);
}

function extractDocxText(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 30) return '';
  // Parse ZIP local file headers to find word/document.xml (zero dependencies).
  let offset = 0;
  while (offset + 30 < buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) { offset++; continue; }
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    if (name === 'word/document.xml' && compSize > 0 && dataStart + compSize <= buf.length) {
      try {
        const raw = buf.subarray(dataStart, dataStart + compSize);
        const xml = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
        return xml
          .replace(/<w:tab[^>]*\/>/g, '\t')
          .replace(/<w:br[^>]*\/>/g, '\n')
          .replace(/<\/w:p>/g, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
          .replace(/\n{3,}/g, '\n\n')
          .trim()
          .slice(0, 80000);
      } catch {
        return '';
      }
    }
    offset = compSize > 0 ? dataStart + compSize : dataStart + 1;
  }
  return '';
}

function readTree(root, maxDepth = 6, maxEntries = 2000) {
  let count = 0;
  function walk(dir, depth) {
    if (depth > maxDepth || count > maxEntries) return [];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    const out = [];
    for (const e of entries) {
      if (count++ > maxEntries) break;
      if (e.name.startsWith('.') && e.name !== '.env' && e.name !== '.gitignore') continue;
      if (SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) out.push({ name: e.name, path: rel, dir: true, children: walk(full, depth + 1) });
      else if (e.isFile()) out.push({ name: e.name, path: rel, dir: false });
    }
    return out;
  }
  return walk(root, 0);
}

function classifyBuffer(name, mimeType, buf) {
  const ext = (String(name || '').split('.').pop() || '').toLowerCase();
  const mt = String(mimeType || '').toLowerCase();
  const size = buf.length;
  if (IMAGE_EXT.has(ext) || mt.startsWith('image/')) {
    if (size > 15 * 1024 * 1024) throw new Error('Image is too large (max 15 MB).');
    const resolvedMime = mt.startsWith('image/') ? mt : (MIME[ext] || 'image/png');
    const base64 = buf.toString('base64');
    return { name, kind: 'image', size, mimeType: resolvedMime, base64, dataUrl: `data:${resolvedMime};base64,${base64}` };
  }
  if (ext === 'pdf' || mt === 'application/pdf') {
    if (size > 20 * 1024 * 1024) throw new Error('PDF is too large (max 20 MB).');
    const text = extractPdfText(buf);
    return { name, kind: 'pdf', size, mimeType: 'application/pdf', base64: buf.toString('base64'), text };
  }
  if (ext === 'docx' || mt.includes('wordprocessingml')) {
    const text = extractDocxText(buf);
    return { name, kind: 'text', size, mimeType: 'text/plain', text: text || '(DOCX file had no extractable text)' };
  }
  if (size > 2 * 1024 * 1024) return { name, kind: 'text', size, text: buf.subarray(0, 200000).toString('utf8'), truncated: true };
  if (buf.includes(0)) return { name, kind: 'binary', size, mimeType: mt || 'application/octet-stream' };
  return { name, kind: 'text', size, mimeType: mt || 'text/plain', text: buf.toString('utf8') };
}

function readFile(root, relPath) {
  const full = path.join(root, relPath);
  assertInside(root, full);
  const stat = fs.statSync(full);
  if (!stat.isFile()) throw new Error('Not a file.');
  const ext = (relPath.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf' && stat.size > 20 * 1024 * 1024) throw new Error('PDF is too large to read (max 20 MB).');
  if (IMAGE_EXT.has(ext) && stat.size > 15 * 1024 * 1024) throw new Error('Image is too large to preview.');
  if (!IMAGE_EXT.has(ext) && ext !== 'pdf' && ext !== 'docx' && stat.size > 2 * 1024 * 1024) {
    return { kind: 'text', size: stat.size, text: '', truncated: true };
  }
  const buf = fs.readFileSync(full);
  return classifyBuffer(relPath, '', buf);
}

function parseAttachment({ name, mimeType, base64 }) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  return classifyBuffer(String(name || 'attachment'), mimeType || '', buf);
}

function writeFile(root, relPath, text) {
  const full = path.join(root, relPath); assertInside(root, full);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, String(text == null ? '' : text), 'utf8');
  return { ok: true, path: relPath };
}
module.exports = { readTree, readFile, writeFile, parseAttachment, extractPdfText, extractDocxText, assertInside };

'use strict';
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif']);
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp', avif: 'image/avif' };

function assertInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Path is outside the project folder.');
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

function readFile(root, relPath) {
  const full = path.join(root, relPath);
  assertInside(root, full);
  const stat = fs.statSync(full);
  if (!stat.isFile()) throw new Error('Not a file.');
  const ext = (relPath.split('.').pop() || '').toLowerCase();
  if (IMAGE_EXT.has(ext)) {
    if (stat.size > 15 * 1024 * 1024) throw new Error('Image is too large to preview.');
    const data = fs.readFileSync(full);
    return { kind: 'image', size: stat.size, dataUrl: `data:${MIME[ext]};base64,${data.toString('base64')}` };
  }
  if (stat.size > 2 * 1024 * 1024) return { kind: 'text', size: stat.size, text: '', truncated: true };
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) return { kind: 'binary', size: stat.size };
  return { kind: 'text', size: stat.size, text: buf.toString('utf8') };
}

module.exports = { readTree, readFile, assertInside };

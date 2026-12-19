'use strict';
/* Custom MCP plugin upload: validate first, run only if it really is an
 * MCP server Vertex can use, otherwise fail with a clear, specific error
 * (what is wrong + how to fix it) so any user can understand it.
 *
 * Supported uploads:
 *  - .zip package: vertex-mcp.json / mcp.json manifest, or package.json
 *    (main/bin/start) with a Node entry, or a Python entry
 *    (main.py/server.py/app.py). Dependencies must be bundled
 *    (node_modules inside the zip); Vertex does not npm/pip install
 *    uploaded code.
 *  - single file: .js/.mjs/.cjs (runs on Vertex's built-in Node runtime)
 *    or .py (needs Python on the computer).
 *  - .json config: { mcpServers: { name: {command,args,env} | {url,headers} } }
 *    or a flat { name, command|url, args, env, headers } manifest.
 *
 * Validation is only the first gate: the manager still does a real
 * initialize + tools/list test before anything is marked Connected.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_FILES = 2000;
const SUPPORTED = '.zip, .js, .mjs, .cjs, .py or .json';

class PluginError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.code = code;
    this.hint = hint || '';
  }
}

function fail(code, message, hint) {
  throw new PluginError(code, message, hint);
}

function slugify(name) {
  const s = String(name || 'custom-mcp').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || 'custom-mcp';
}

function prettyName(fileName) {
  const base = path.basename(fileName).replace(/\.[^.]+$/, '');
  const words = base.replace(/[-_]+/g, ' ').trim();
  return words ? words.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Custom MCP';
}

/* Does this source look like an MCP server at all? SDK servers mention
 * McpServer/Server/FastMCP; raw JSON-RPC servers handle initialize /
 * tools/list. Random scripts are refused before they ever run. */
function looksLikeMcpServer(source) {
  const s = String(source || '');
  return /modelcontextprotocol|McpServer|FastMCP|mcp\.server|from\s+mcp\b|import\s+mcp\b/i.test(s)
    || (/initialize/.test(s) && /tools\/list|tools\.list|list_tools|ListTools/.test(s))
    || (/jsonrpc/.test(s) && /tools/.test(s));
}

function assertMcpSource(source, fileLabel) {
  if (!String(source || '').trim()) {
    fail('EMPTY_FILE', `${fileLabel} is empty.`,
      'Upload the actual MCP server file, not an empty file.');
  }
  if (!looksLikeMcpServer(source)) {
    fail('NOT_AN_MCP_SERVER',
      `${fileLabel} does not look like an MCP server: no MCP SDK usage (McpServer / FastMCP / @modelcontextprotocol) and no initialize + tools/list handling was found.`,
      'Vertex can only run MCP servers. Upload a server built with the MCP SDK, or one that answers JSON-RPC initialize and tools/list on stdio.');
  }
}

/* ------------------------- config validation ------------------------ */
function validateEnvObject(env, label) {
  if (env === undefined || env === null) return {};
  if (typeof env !== 'object' || Array.isArray(env)) {
    fail('BAD_CONFIG', `${label} must be an object of KEY: "value" pairs.`,
      'Example: "env": { "API_KEY": "your-key" }');
  }
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
      fail('BAD_CONFIG', `${label} has an invalid variable name "${k}".`,
        'Variable names may only contain letters, numbers and underscores, and must not start with a number.');
    }
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      fail('BAD_CONFIG', `${label}.${k} must be a text value.`,
        'Put the value in quotes, for example "API_KEY": "abc123".');
    }
    out[k] = String(v);
  }
  return out;
}

function safeHttpUrl(v) {
  try {
    const u = new URL(String(v || '').trim());
    return /^https?:$/.test(u.protocol) ? u.toString() : '';
  } catch { return ''; }
}

function validateServerConfig(cfg, fallbackName) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    fail('BAD_CONFIG', 'The MCP configuration must be a JSON object.',
      'Example: { "mcpServers": { "my-server": { "command": "npx", "args": ["-y", "my-mcp-package"] } } }');
  }
  const name = String(cfg.name || fallbackName || '').trim();
  if (!name) {
    fail('BAD_CONFIG', 'The MCP configuration has no name.',
      'Add a "name" field, for example "name": "My MCP server".');
  }
  const hasCommand = typeof cfg.command === 'string' && cfg.command.trim();
  const hasUrl = typeof cfg.url === 'string' && cfg.url.trim();
  if (hasCommand && hasUrl) {
    fail('BAD_CONFIG', `"${name}" has both "command" and "url".`,
      'Keep only one: "command" for a local server, or "url" for a remote server.');
  }
  if (!hasCommand && !hasUrl) {
    fail('BAD_CONFIG', `"${name}" has neither "command" nor "url", so Vertex does not know how to run it.`,
      'Add "command" (local server) or "url" (remote server), for example "url": "https://example.com/mcp".');
  }
  const env = validateEnvObject(cfg.env, 'env');
  const headers = validateEnvObject(cfg.headers, 'headers');
  if (hasUrl) {
    let u;
    try { u = new URL(cfg.url.trim()); } catch {
      fail('BAD_URL', `"${cfg.url}" is not a valid URL.`,
        'Use a full URL starting with https://, for example https://example.com/mcp');
    }
    if (!/^https?:$/.test(u.protocol)) {
      fail('BAD_URL', `Only http:// and https:// MCP URLs are supported, not "${u.protocol}//".`,
        'Use the server\'s https:// MCP endpoint URL.');
    }
    return {
      name,
      description: String(cfg.description || ''),
      version: String(cfg.version || ''),
      custom: { type: 'remote', url: u.toString(), name, website: safeHttpUrl(cfg.website || cfg.homepage), repo: safeHttpUrl(cfg.repo || cfg.repository) },
      secretEnv: env,
      secretHeaders: headers,
    };
  }
  let args = [];
  if (cfg.args !== undefined) {
    if (!Array.isArray(cfg.args) || cfg.args.some((a) => typeof a !== 'string' && typeof a !== 'number')) {
      fail('BAD_CONFIG', `"args" for "${name}" must be a list of text values.`,
        'Example: "args": ["-y", "my-mcp-package"]');
    }
    args = cfg.args.map(String);
  }
  return {
    name,
    description: String(cfg.description || ''),
    version: String(cfg.version || ''),
    custom: { type: 'local', command: cfg.command.trim(), args, name, website: safeHttpUrl(cfg.website || cfg.homepage), repo: safeHttpUrl(cfg.repo || cfg.repository) },
    secretEnv: env,
    secretHeaders: headers,
  };
}

function parseConfigJson(text, fileLabel) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    fail('BAD_JSON', `${fileLabel} is not valid JSON (${e.message}).`,
      'Fix the JSON syntax — check for missing commas, quotes or brackets — then upload again.');
  }
  if (json && typeof json === 'object' && json.mcpServers && typeof json.mcpServers === 'object') {
    const names = Object.keys(json.mcpServers);
    if (!names.length) {
      fail('BAD_CONFIG', `${fileLabel} has an empty "mcpServers" object — there is no server to add.`,
        'Add one server inside "mcpServers", with a "command" or "url".');
    }
    if (names.length > 1) {
      fail('BAD_CONFIG',
        `${fileLabel} contains ${names.length} servers (${names.join(', ')}). Vertex adds one uploaded plugin at a time.`,
        'Upload a config with only the one server you want to add, then repeat for the others.');
    }
    return validateServerConfig({ ...json.mcpServers[names[0]], name: names[0] }, names[0]);
  }
  if (json && typeof json === 'object' && json.servers && typeof json.servers === 'object') {
    const names = Object.keys(json.servers);
    if (names.length !== 1) {
      fail('BAD_CONFIG', `${fileLabel} must contain exactly one server in "servers" (found ${names.length}).`,
        'Upload a config with only the one server you want to add.');
    }
    return validateServerConfig({ ...json.servers[names[0]], name: names[0] }, names[0]);
  }
  return validateServerConfig(json, prettyName(fileLabel));
}

/* ------------------------------ zip --------------------------------- */
/* Minimal safe zip reader (stored + deflate). Rejects path traversal,
 * absolute paths, symlinks and zip bombs — uploaded code must stay
 * inside its own plugin folder. */
function unzipTo(buffer, destDir) {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) {
    fail('BAD_ZIP', 'This file is not a valid .zip archive.',
      'Re-create the zip of your MCP plugin folder and upload it again.');
  }
  // Find End Of Central Directory.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65536); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) {
    fail('BAD_ZIP', 'This .zip archive is damaged (no central directory found).',
      'Re-create the zip of your MCP plugin folder and upload it again.');
  }
  const count = buffer.readUInt16LE(eocd + 10);
  let off = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ZIP_FILES) {
    fail('ZIP_TOO_BIG', `This zip contains ${count} files; Vertex accepts at most ${MAX_ZIP_FILES}.`,
      'Remove unneeded files (tests, caches, .git) and zip the plugin again.');
  }
  let totalOut = 0;
  const written = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buffer.length || buffer.readUInt32LE(off) !== 0x02014b50) {
      fail('BAD_ZIP', 'This .zip archive is damaged (bad central directory).',
        'Re-create the zip of your MCP plugin folder and upload it again.');
    }
    const method = buffer.readUInt16LE(off + 10);
    const compSize = buffer.readUInt32LE(off + 20);
    const rawSize = buffer.readUInt32LE(off + 24);
    const nameLen = buffer.readUInt16LE(off + 28);
    const extraLen = buffer.readUInt16LE(off + 30);
    const commentLen = buffer.readUInt16LE(off + 32);
    const extAttrs = buffer.readUInt32LE(off + 38);
    const localOff = buffer.readUInt32LE(off + 42);
    const name = buffer.toString('utf8', off + 46, off + 46 + nameLen).replace(/\\/g, '/');
    off += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/')) continue;
    if (name.startsWith('__MACOSX/') || path.posix.basename(name) === '.DS_Store') continue;
    const mode = (extAttrs >>> 16) & 0xffff;
    if ((mode & 0o170000) === 0o120000) {
      fail('UNSAFE_ZIP', `This zip contains a symbolic link ("${name}"), which Vertex does not accept.`,
        'Replace links with the real files and zip the plugin again.');
    }
    if (path.posix.isAbsolute(name) || name.split('/').includes('..')) {
      fail('UNSAFE_ZIP', `This zip contains an unsafe path ("${name}") outside the plugin folder.`,
        'Zip only the plugin folder contents, with normal relative file paths.');
    }
    totalOut += rawSize;
    if (totalOut > MAX_UNPACKED_BYTES) {
      fail('ZIP_TOO_BIG', 'This zip unpacks to more than 200 MB.',
        'Remove large unneeded files and zip the plugin again.');
    }
    if (localOff + 30 > buffer.length || buffer.readUInt32LE(localOff) !== 0x04034b50) {
      fail('BAD_ZIP', `This .zip archive is damaged (entry "${name}").`,
        'Re-create the zip of your MCP plugin folder and upload it again.');
    }
    const lNameLen = buffer.readUInt16LE(localOff + 26);
    const lExtraLen = buffer.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buffer.subarray(dataStart, dataStart + compSize);
    let data;
    try {
      if (method === 0) data = Buffer.from(comp);
      else if (method === 8) data = zlib.inflateRawSync(comp, { maxOutputLength: MAX_UNPACKED_BYTES });
      else {
        fail('BAD_ZIP', `This zip uses compression method ${method}, which Vertex cannot read.`,
          'Re-create the zip with normal (deflate) compression.');
      }
    } catch (e) {
      if (e instanceof PluginError) throw e;
      fail('BAD_ZIP', `This .zip archive is damaged (could not unpack "${name}").`,
        'Re-create the zip of your MCP plugin folder and upload it again.');
    }
    const dest = path.join(destDir, ...name.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    written.push(name);
  }
  if (!written.length) {
    fail('EMPTY_ZIP', 'This zip contains no files.',
      'Zip your MCP plugin files (entry file, package.json/manifest) and upload again.');
  }
  return written;
}

function findPluginRoot(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.'));
  if (entries.length === 1 && entries[0].isDirectory()) {
    return path.join(dir, entries[0].name);
  }
  return dir;
}

const NODE_ENTRIES = ['server.js', 'index.js', 'main.js', 'server.mjs', 'index.mjs',
  'src/index.js', 'src/server.js', 'src/main.js', 'dist/index.js', 'build/index.js'];
const PY_ENTRIES = ['main.py', 'server.py', 'app.py', 'src/main.py', 'src/server.py'];

function firstExisting(root, candidates) {
  for (const c of candidates) {
    const p = path.join(root, ...c.split('/'));
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return c;
  }
  return null;
}

function entryRuntime(entry) {
  if (/\.(js|mjs|cjs)$/i.test(entry)) return 'node';
  if (/\.py$/i.test(entry)) return 'python';
  return null;
}

function validateZipPlugin(root, fallbackName) {
  // 1) Explicit manifest wins.
  for (const manifestName of ['vertex-mcp.json', 'mcp.json', 'manifest.json']) {
    const manifestPath = path.join(root, manifestName);
    if (!fs.existsSync(manifestPath)) continue;
    const text = fs.readFileSync(manifestPath, 'utf8');
    let json;
    try { json = JSON.parse(text); } catch (e) {
      fail('BAD_JSON', `${manifestName} is not valid JSON (${e.message}).`,
        'Fix the JSON syntax in the manifest, zip the plugin again and re-upload.');
    }
    if (json && (json.mcpServers || json.servers || json.url)) {
      return parseConfigJson(text, manifestName);
    }
    if (json && typeof json.entry === 'string' && json.entry.trim()) {
      const entry = json.entry.trim().replace(/\\/g, '/');
      const entryPath = path.join(root, ...entry.split('/'));
      if (entry.split('/').includes('..') || !fs.existsSync(entryPath)) {
        fail('ENTRY_NOT_FOUND',
          `${manifestName} points to entry "${entry}", but that file is not inside the zip.`,
          'Fix the "entry" path in the manifest or include the entry file in the zip.');
      }
      const runtime = entryRuntime(entry);
      if (!runtime) {
        fail('UNSUPPORTED_ENTRY',
          `Entry "${entry}" is not a Node (.js/.mjs/.cjs) or Python (.py) file, so Vertex cannot run it.`,
          'Point "entry" to your MCP server\'s .js or .py file.');
      }
      assertMcpSource(fs.readFileSync(entryPath, 'utf8'), entry);
      return {
        name: String(json.name || fallbackName),
        description: String(json.description || ''),
        version: String(json.version || ''),
        custom: { type: 'plugin', runtime, entry, name: String(json.name || fallbackName), website: safeHttpUrl(json.website || json.homepage), repo: safeHttpUrl(json.repo || json.repository) },
        secretEnv: validateEnvObject(json.env, 'env'),
        secretHeaders: {},
      };
    }
    if (json && typeof json.command === 'string') {
      return validateServerConfig(json, fallbackName);
    }
    fail('BAD_MANIFEST',
      `${manifestName} does not say how to run this plugin: it needs "entry" (a .js/.py file in the zip), "command", or "url".`,
      'Example manifest: { "name": "My MCP", "entry": "server.js" }');
  }

  // 2) package.json (Node plugin).
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch (e) {
      fail('BAD_JSON', `package.json is not valid JSON (${e.message}).`,
        'Fix package.json, zip the plugin again and re-upload.');
    }
    let entry = null;
    const bin = typeof pkg.bin === 'string' ? pkg.bin
      : (pkg.bin && typeof pkg.bin === 'object' ? Object.values(pkg.bin)[0] : null);
    for (const candidate of [pkg.main, bin]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const c = candidate.trim().replace(/^\.\//, '').replace(/\\/g, '/');
        if (fs.existsSync(path.join(root, ...c.split('/')))) { entry = c; break; }
        fail('ENTRY_NOT_FOUND',
          `package.json points to "${candidate}", but that file is not inside the zip.`,
          'Build the plugin first (so the entry file exists) or fix "main"/"bin" in package.json, then zip again.');
      }
    }
    if (!entry && pkg.scripts && typeof pkg.scripts.start === 'string') {
      const m = /node\s+([^\s]+\.(?:js|mjs|cjs))/.exec(pkg.scripts.start);
      if (m && fs.existsSync(path.join(root, ...m[1].replace(/^\.\//, '').split('/')))) {
        entry = m[1].replace(/^\.\//, '');
      }
    }
    if (!entry) entry = firstExisting(root, NODE_ENTRIES);
    if (!entry) {
      fail('ENTRY_NOT_FOUND',
        'Vertex could not find this plugin\'s entry file: package.json has no usable "main"/"bin"/"start", and no server.js/index.js/main.js is in the zip.',
        'Add "main": "server.js" to package.json (with that file in the zip), or add a vertex-mcp.json manifest with "entry".');
    }
    if (!entryRuntime(entry)) {
      fail('UNSUPPORTED_ENTRY',
        `Entry "${entry}" is not a Node (.js/.mjs/.cjs) file, so Vertex cannot run it.`,
        'Point package.json "main" to the built .js entry file.');
    }
    const deps = { ...(pkg.dependencies || {}) };
    if (Object.keys(deps).length && !fs.existsSync(path.join(root, 'node_modules'))) {
      fail('DEPS_MISSING',
        `This plugin needs npm packages (${Object.keys(deps).slice(0, 6).join(', ')}${Object.keys(deps).length > 6 ? ', …' : ''}) but the zip has no node_modules folder, so it would crash on start.`,
        'Run npm install in the plugin folder, then zip it again including node_modules (or bundle it into one .js file). Vertex does not install uploaded code.');
    }
    assertMcpSource(fs.readFileSync(path.join(root, ...entry.split('/')), 'utf8'), entry);
    return {
      name: String(pkg.displayName || pkg.name || fallbackName),
      description: String(pkg.description || ''),
      version: String(pkg.version || ''),
      custom: { type: 'plugin', runtime: 'node', entry, name: String(pkg.displayName || pkg.name || fallbackName), website: safeHttpUrl(pkg.homepage), repo: safeHttpUrl(typeof pkg.repository === 'string' ? pkg.repository : pkg.repository && pkg.repository.url) },
      secretEnv: {},
      secretHeaders: {},
    };
  }

  // 3) Bare entry file in the zip.
  const nodeEntry = firstExisting(root, NODE_ENTRIES);
  const pyEntry = firstExisting(root, PY_ENTRIES);
  const entry = nodeEntry || pyEntry;
  if (!entry) {
    const top = fs.readdirSync(root).filter((n) => !n.startsWith('.')).slice(0, 10);
    fail('ENTRY_NOT_FOUND',
      `Vertex could not find an MCP entry file in this zip (looked for vertex-mcp.json, package.json, ${NODE_ENTRIES.slice(0, 3).join('/')}, ${PY_ENTRIES.slice(0, 3).join('/')}). Found: ${top.join(', ') || 'nothing'}.`,
      'Add a vertex-mcp.json manifest like { "name": "My MCP", "entry": "server.js" }, or name your entry file server.js / main.py.');
  }
  if (pyEntry && !nodeEntry && fs.existsSync(path.join(root, 'requirements.txt'))) {
    const req = fs.readFileSync(path.join(root, 'requirements.txt'), 'utf8')
      .split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (req.length) {
      fail('DEPS_MISSING',
        `This Python plugin needs packages (${req.slice(0, 6).join(', ')}) from requirements.txt, which Vertex does not install for uploaded code.`,
        'Install the requirements into the plugin folder (pip install -t . -r requirements.txt) and zip again, or use a single-file server with no extra packages.');
    }
  }
  assertMcpSource(fs.readFileSync(path.join(root, ...entry.split('/')), 'utf8'), entry);
  return {
    name: fallbackName,
    description: '',
    version: '',
    custom: { type: 'plugin', runtime: entryRuntime(entry), entry, name: fallbackName },
    secretEnv: {},
    secretHeaders: {},
  };
}

/* --------------------------- install -------------------------------- */
/* Validate + copy into dataDir/mcp-plugins/<id>. On any failure the
 * half-installed folder is removed — nothing broken stays behind.
 * Returns { id, name, description, version, custom, secretEnv,
 *           secretHeaders, pluginDir } ready for the manager; the
 * caller must still run the real connect test and call
 * removePlugin() if that test fails. */
function installPlugin({ filePath, dataDir }) {
  if (!filePath || !fs.existsSync(filePath)) {
    fail('FILE_NOT_FOUND', 'The selected file could not be found.',
      'Select the plugin file again.');
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    fail('NOT_A_FILE', 'Please select a plugin file, not a folder.',
      `Supported uploads: ${SUPPORTED}. For a plugin folder, zip it first.`);
  }
  if (stat.size === 0) {
    fail('EMPTY_FILE', `"${path.basename(filePath)}" is empty (0 bytes).`,
      'Upload the actual MCP plugin file.');
  }
  if (stat.size > MAX_UPLOAD_BYTES) {
    fail('FILE_TOO_BIG',
      `"${path.basename(filePath)}" is ${(stat.size / 1024 / 1024).toFixed(1)} MB; Vertex accepts uploads up to 50 MB.`,
      'Remove large unneeded files (tests, caches, media) and upload again.');
  }
  const ext = path.extname(filePath).toLowerCase();
  if (!['.zip', '.js', '.mjs', '.cjs', '.py', '.json'].includes(ext)) {
    fail('UNSUPPORTED_TYPE',
      `Vertex cannot run "${ext || 'this'}" files as MCP plugins. Supported uploads: ${SUPPORTED}.`,
      ext === '.exe' || ext === '.dll' || ext === '.bat' || ext === '.sh'
        ? 'Executable/script files are not accepted for safety. Upload the MCP server source (.js/.py), a .zip package, or a .json config.'
        : 'Upload your MCP server as a .zip package, a single .js/.py file, or a .json config.');
  }

  const fallbackName = prettyName(filePath);
  const id = `custom-mcp-${slugify(fallbackName)}-${crypto.randomBytes(3).toString('hex')}`;
  const pluginDir = path.join(dataDir, 'mcp-plugins', id);
  fs.mkdirSync(pluginDir, { recursive: true });
  try {
    let result;
    if (ext === '.json') {
      result = parseConfigJson(fs.readFileSync(filePath, 'utf8'), path.basename(filePath));
      fs.copyFileSync(filePath, path.join(pluginDir, 'config.json'));
    } else if (ext === '.zip') {
      unzipTo(fs.readFileSync(filePath), pluginDir);
      const root = findPluginRoot(pluginDir);
      result = validateZipPlugin(root, fallbackName);
      result.custom.root = path.relative(pluginDir, root).split(path.sep).join('/');
    } else {
      const source = fs.readFileSync(filePath, 'utf8');
      assertMcpSource(source, path.basename(filePath));
      const entry = 'server' + ext;
      fs.writeFileSync(path.join(pluginDir, entry), source);
      result = {
        name: fallbackName,
        description: '',
        version: '',
        custom: { type: 'plugin', runtime: entryRuntime(entry), entry, name: fallbackName },
        secretEnv: {},
        secretHeaders: {},
      };
    }
    result.id = id;
    result.pluginDir = pluginDir;
    result.custom = {
      ...result.custom,
      name: result.name,
      description: result.description || '',
      version: result.version || '',
      sourceFile: path.basename(filePath),
      pluginId: id,
    };
    return result;
  } catch (e) {
    try { fs.rmSync(pluginDir, { recursive: true, force: true }); } catch { /* noop */ }
    throw e;
  }
}

function removePluginFiles(dataDir, id) {
  if (!id || /[/\\]|\.\./.test(id)) return;
  try {
    // maxRetries covers Windows briefly holding file handles after
    // the plugin process is killed.
    fs.rmSync(path.join(dataDir, 'mcp-plugins', id),
      { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch { /* noop */ }
}

/* Turn any connect/validation failure into a clear user-facing error:
 * what happened + what to do. Raw detail is kept at the end. */
function explainMcpError(e, name) {
  const raw = String((e && e.message) || e || 'Unknown error');
  if (e instanceof PluginError) {
    return { code: e.code, message: e.message, hint: e.hint };
  }
  const label = name ? `"${name}"` : 'This MCP server';
  const rules = [
    [/timed out/i, 'NO_RESPONSE',
      `${label} started but did not answer the MCP initialize request in time.`,
      'It may be waiting for input, stuck, or printing logs instead of MCP messages. MCP servers must speak JSON-RPC on stdout and send logs to stderr.'],
    [/exited \(code/i, 'SERVER_EXITED',
      `${label} stopped before it finished connecting.`,
      'Check the error detail below — common causes are a missing API key/environment variable, a missing package, or a crash in the server code.'],
    [/is not recognized|command not found|ENOENT|Could not start/i, 'COMMAND_NOT_FOUND',
      `${label} could not start because a required program was not found on this computer.`,
      'Install the missing program (for example Node.js or Python), check it works in a terminal, then try again.'],
    [/Cannot find module|MODULE_NOT_FOUND/i, 'DEPS_MISSING',
      `${label} is missing a Node.js package it needs.`,
      'Run npm install in the plugin folder and upload the zip again including node_modules, or bundle the plugin into one .js file.'],
    [/ModuleNotFoundError|No module named/i, 'DEPS_MISSING',
      `${label} is missing a Python package it needs.`,
      'Install its requirements into the plugin folder and zip again, or use a server with no extra packages.'],
    [/No internet|ENOTFOUND|EAI_AGAIN|fetch failed/i, 'NO_INTERNET',
      `${label} could not be reached — there is no internet connection or the address does not exist.`,
      'Check your internet connection and the server URL, then try again.'],
    [/401|403|refused authorization|unauthorized/i, 'AUTH_FAILED',
      `${label} refused the connection (authorization failed).`,
      'It may need sign-in, an API key, or a pre-registered OAuth client. Check its documentation for how clients connect.'],
    [/no tools|0 tools/i, 'NO_TOOLS',
      `${label} connected but offers no tools, so Vertex has nothing to use.`,
      'An MCP server for Vertex must expose at least one tool via tools/list.'],
  ];
  for (const [re, code, message, hint] of rules) {
    if (re.test(raw)) return { code, message, hint, detail: raw };
  }
  return {
    code: 'CONNECT_FAILED',
    message: `${label} could not connect.`,
    hint: 'Check the error detail below and the server\'s documentation, fix the cause, then try again.',
    detail: raw,
  };
}

module.exports = {
  installPlugin, removePluginFiles, explainMcpError, parseConfigJson,
  validateServerConfig, looksLikeMcpServer, unzipTo, PluginError,
  MAX_UPLOAD_BYTES, SUPPORTED,
};

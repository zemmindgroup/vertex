// Pure helpers for the Vertex custom installer (unit-tested).
const path = require('path');

function parseArgs(argv) {
  const out = { silent: false, uninstall: false, dir: '', launch: true };
  for (const a of argv || []) {
    const s = String(a);
    if (s === '/S' || s === '--silent' || s === '-s') out.silent = true;
    else if (s === '--uninstall') out.uninstall = true;
    else if (s === '--no-launch') out.launch = false;
    else if (s.startsWith('--dir=')) out.dir = s.slice(6).replace(/^"|"$/g, '');
    else if (/^\/D=/i.test(s)) out.dir = s.slice(3).replace(/^"|"$/g, '');
  }
  return out;
}

function defaultInstallDir(env) {
  const local = env.LOCALAPPDATA || path.join(env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Local');
  return path.join(local, 'Programs', 'Vertex');
}

function dataDir(env) {
  const roaming = env.APPDATA || path.join(env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Roaming');
  return path.join(roaming, 'Vertex'); // chats/keys/settings — never deleted by installer
}

function validateDest(dest) {
  const d = String(dest || '').trim();
  if (!d) return 'Please choose a destination folder.';
  if (!/^[a-zA-Z]:[\\/]/.test(d) && !d.startsWith('\\\\')) return 'Please choose a full path, for example D:\\Vertex.';
  if (/^[a-zA-Z]:[\\/]?$/.test(d)) return 'Please choose a folder inside the drive, for example D:\\Vertex.';
  const lower = d.toLowerCase().replace(/[\\/]+$/, '');
  if (lower.endsWith('\\appdata\\roaming\\vertex')) return 'That folder holds your chats and keys. Please choose another folder for the program files.';
  return '';
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return 'unknown';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

// Registry commands (HKCU — no admin needed) for context menu + uninstall entry.
function registryCommands(dest, version) {
  const exe = path.win32.join(dest, 'Vertex.exe');
  const unins = path.win32.join(dest, 'Uninstall Vertex.exe');
  const icon = path.win32.join(dest, 'Vertex.ico');
  const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  return [
    ['add', 'HKCU\\Software\\Classes\\*\\shell\\Open with Vertex', '/ve', '/d', 'Open with Vertex', '/f'],
    ['add', 'HKCU\\Software\\Classes\\*\\shell\\Open with Vertex', '/v', 'Icon', '/d', icon, '/f'],
    ['add', 'HKCU\\Software\\Classes\\*\\shell\\Open with Vertex\\command', '/ve', '/d', `${q(exe)} "%1"`, '/f'],
    ['add', 'HKCU\\Software\\Classes\\Directory\\shell\\Open with Vertex', '/ve', '/d', 'Open with Vertex', '/f'],
    ['add', 'HKCU\\Software\\Classes\\Directory\\shell\\Open with Vertex', '/v', 'Icon', '/d', icon, '/f'],
    ['add', 'HKCU\\Software\\Classes\\Directory\\shell\\Open with Vertex\\command', '/ve', '/d', `${q(exe)} "%1"`, '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'DisplayName', '/d', 'Vertex', '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'DisplayVersion', '/d', version || '0.1.0', '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'Publisher', '/d', 'Vertex', '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'InstallLocation', '/d', dest, '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'DisplayIcon', '/d', icon, '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'UninstallString', '/d', `${q(unins)} --uninstall`, '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'QuietUninstallString', '/d', `${q(unins)} --uninstall --silent`, '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'EstimatedSize', '/t', 'REG_DWORD', '/d', '650000', '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'NoModify', '/t', 'REG_DWORD', '/d', '1', '/f'],
    ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex', '/v', 'NoRepair', '/t', 'REG_DWORD', '/d', '1', '/f'],
  ];
}

function shortcutScript(dest, desktop, startMenu) {
  const exe = path.win32.join(dest, 'Vertex.exe');
  const lines = ['$s = New-Object -ComObject WScript.Shell'];
  const mk = (where) => ` $l = $s.CreateShortcut("${where}"); $l.TargetPath = "${exe}"; $l.WorkingDirectory = "${dest}"; $l.IconLocation = "${dest}\\Vertex.ico"; $l.Description = "Vertex"; $l.Save();`;
  if (desktop) lines.push(`$d = [Environment]::GetFolderPath('Desktop');` + mk('$d\\Vertex.lnk'.replace('$d', '$d')));
  if (startMenu) lines.push(`$m = Join-Path ([Environment]::GetFolderPath('Programs')) 'Vertex'; New-Item -ItemType Directory -Force $m | Out-Null;` + mk('$m\\Vertex.lnk'));
  return lines.join('\n');
}

function removeFromPathScript(dest) {
  const d = String(dest).replace(/'/g, "''");
  return `$p=[Environment]::GetEnvironmentVariable('Path','User'); if($p){$n=(($p -split ';') | Where-Object { $_ -and $_ -ne '${d}' }) -join ';'; [Environment]::SetEnvironmentVariable('Path',$n,'User')}`;
}
const UNINSTALL_KEYS = [
  'HKCU\\Software\\Classes\\*\\shell\\Open with Vertex',
  'HKCU\\Software\\Classes\\Directory\\shell\\Open with Vertex',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Vertex',
];
// Wrap a PNG in an .ico container (Vista+ PNG-compressed icon entry).
function pngToIco(png, size) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size; entry[1] = size >= 256 ? 0 : size;
  entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8); entry.writeUInt32LE(22, 12);
  return Buffer.concat([head, entry, png]);
}
module.exports = { parseArgs, pngToIco, defaultInstallDir, dataDir, validateDest, formatBytes, registryCommands, shortcutScript, removeFromPathScript, UNINSTALL_KEYS, listFiles };

// List payload files. fsImpl must be original-fs inside Electron so that
// resources/app.asar is treated as a real file, not a virtual directory.
function listFiles(fsImpl, dir, base = dir, out = []) {
  for (const e of fsImpl.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && !/\.asar$/i.test(e.name)) listFiles(fsImpl, p, base, out);
    else out.push({ src: p, rel: path.relative(base, p), size: fsImpl.statSync(p).size });
  }
  return out;
}

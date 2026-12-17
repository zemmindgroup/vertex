// Vertex custom installer — approved design, real install.
// Program files go to the folder the user picks (any drive, e.g. D:\Vertex).
// Chats/keys/settings always stay in %APPDATA%\Vertex and survive install,
// update and uninstall. Silent mode (/S) is used by Vertex auto-update:
// installs over the previous location and relaunches Vertex.
const { app, BrowserWindow, ipcMain, dialog, nativeImage } = require('electron');
// original-fs bypasses Electron's asar patching: with plain fs, copying the
// payload's resources/app.asar fails ENOENT because Electron treats .asar
// files as directories. This was the 27% install failure.
let fs; try { fs = require('original-fs'); } catch { fs = require('fs'); }
const path = require('path');
const { spawn, execFile } = require('child_process');
const core = require('./install-core');

const VERSION = require('./package.json').version;
const args = core.parseArgs(process.argv.slice(1));
const DATA_DIR = core.dataDir(process.env);
let win = null;

function payloadDir() {
  const candidates = [
    path.join(process.resourcesPath || '', 'payload'),
    path.join(__dirname, 'payload'),
    path.join(__dirname, '..', 'dist', 'win-unpacked'),
  ];
  return candidates.find((p) => p && fs.existsSync(path.join(p, 'Vertex.exe'))) || '';
}

function previousDest() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'install.json'), 'utf8'));
    if (j && j.dest) return j.dest;
  } catch { /* first install */ }
  return '';
}

function run(file, argv) {
  return new Promise((resolve) => execFile(file, argv, { windowsHide: true }, () => resolve()));
}
function ps(script) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
}

const listFiles = (dir) => core.listFiles(fs, dir);

async function install(opts, onProgress) {
  const dest = String(opts.dest || '').trim();
  const err = core.validateDest(dest);
  if (err) throw new Error(err);
  const payload = payloadDir();
  if (!payload) throw new Error('Vertex program files are missing from this installer. Please download VertexInstaller.exe again.');
  const report = (pct, status) => { if (onProgress) onProgress({ pct: Math.min(100, Math.round(pct)), status }); };

  report(2, 'Closing Vertex if it is running...');
  if (process.platform === 'win32') await run('taskkill.exe', ['/IM', 'Vertex.exe', '/F']);

  const files = listFiles(payload);
  const total = files.reduce((a, f) => a + f.size, 0) || 1;
  let done = 0;
  fs.mkdirSync(dest, { recursive: true });
  for (const f of files) {
    const to = path.join(dest, f.rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f.src, to);
    done += f.size;
    report(5 + (done / total) * 80, `Copying ${f.rel.split(path.sep)[0]}...`);
  }
  if (!fs.existsSync(path.join(dest, 'Vertex.exe'))) throw new Error('Install incomplete: Vertex.exe was not copied.');

  report(88, 'Creating shortcuts...');
  if (process.platform === 'win32') {
    if (opts.desktop || opts.startMenu) await ps(core.shortcutScript(dest, !!opts.desktop, !!opts.startMenu));
    report(92, 'Adding Explorer menu and uninstaller...');
    const cmds = core.registryCommands(dest, VERSION)
      .filter((c) => opts.contextMenu || !c[1].includes('\\shell\\Open with Vertex'));
    for (const c of cmds) await run('reg.exe', c);
    // Uninstaller = copy of this setup program, run with --uninstall.
    // Grey-background V icon next to the program: shortcuts, Explorer menu
    // and Settings > Apps all point at it, so the icon is right everywhere.
    try {
      const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'logo.png')).resize({ width: 256, height: 256 });
      fs.writeFileSync(path.join(dest, 'Vertex.ico'), core.pngToIco(img.toPNG(), 256));
    } catch { /* icon optional */ }
    // Uninstaller = copy of this setup program (the original portable file,
    // not the extracted temp exe), run with --uninstall.
    try { fs.copyFileSync(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, path.join(dest, 'Uninstall Vertex.exe')); } catch { /* portable temp exe */ }
    if (opts.addToPath) {
      await ps(`$p=[Environment]::GetEnvironmentVariable('Path','User'); if(($p -split ';') -notcontains '${dest.replace(/'/g, "''")}'){[Environment]::SetEnvironmentVariable('Path',($p.TrimEnd(';')+';${dest.replace(/'/g, "''")}'),'User')}`);
    }
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'install.json'), JSON.stringify({ dest, version: VERSION, installedAt: new Date().toISOString() }, null, 2));
  report(100, 'Done');
  return { dest };
}

async function uninstall() {
  const dest = previousDest() || path.dirname(process.execPath);
  if (process.platform === 'win32') {
    await run('taskkill.exe', ['/IM', 'Vertex.exe', '/F']);
    for (const key of core.UNINSTALL_KEYS) await run('reg.exe', ['delete', key, '/f']);
    await ps(core.removeFromPathScript(dest));
    await ps(`Remove-Item "$([Environment]::GetFolderPath('Desktop'))\\Vertex.lnk" -Force -ErrorAction SilentlyContinue; Remove-Item (Join-Path ([Environment]::GetFolderPath('Programs')) 'Vertex') -Recurse -Force -ErrorAction SilentlyContinue`);
  }
  try { fs.rmSync(path.join(DATA_DIR, 'install.json'), { force: true }); } catch { /* keep data */ }
  // Remove program files only. %APPDATA%\Vertex (chats/keys) is kept.
  const self = process.execPath;
  for (const e of fs.readdirSync(dest)) {
    const p = path.join(dest, e);
    if (path.resolve(p) === path.resolve(self)) continue;
    fs.rmSync(p, { recursive: true, force: true });
  }
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', `timeout /t 2 >nul & rmdir /s /q "${dest}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}

function launchVertex(dest) {
  const exe = path.join(dest, 'Vertex.exe');
  if (fs.existsSync(exe)) spawn(exe, [], { detached: true, stdio: 'ignore', cwd: dest }).unref();
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.vertex.setup');
  if (args.uninstall) {
    if (!args.silent) {
      const r = await dialog.showMessageBox({
        type: 'question', title: 'Uninstall Vertex', icon: path.join(__dirname, 'assets', 'logo.png'),
        message: 'Remove Vertex from this computer?',
        detail: 'Program files, shortcuts and the Explorer menu will be removed. Your chats, API keys and settings in %APPDATA%\\Vertex will be kept.',
        buttons: ['Uninstall', 'Cancel'], defaultId: 0, cancelId: 1,
      });
      if (r.response !== 0) { app.quit(); return; }
    }
    try { await uninstall(); } catch { /* best effort */ }
    if (!args.silent) await dialog.showMessageBox({ type: 'info', title: 'Uninstall Vertex', icon: path.join(__dirname, 'assets', 'logo.png'), message: 'Vertex has been removed.', detail: 'Your chats, keys and settings were kept in %APPDATA%\\Vertex.', buttons: ['OK'] });
    app.quit(); return;
  }
  if (args.silent) {
    const dest = args.dir || previousDest() || core.defaultInstallDir(process.env);
    try {
      await install({ dest, desktop: true, startMenu: true, contextMenu: true, addToPath: true });
      if (args.launch) launchVertex(dest);
    } catch (e) { console.error('Vertex silent install failed:', e.message); process.exitCode = 1; }
    app.quit(); return;
  }
  win = new BrowserWindow({
    width: 780, height: 580, resizable: false, frame: false, show: false,
    title: 'Setup - Vertex', icon: path.join(__dirname, 'assets', 'logo.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
});

ipcMain.handle('setup:defaults', async (_e, dest) => {
  const d = String(dest || '').trim() || previousDest() || core.defaultInstallDir(process.env);
  let required = 'about 650 MB'; let available = 'unknown';
  try {
    const payload = payloadDir();
    if (payload) required = core.formatBytes(listFiles(payload).reduce((a, f) => a + f.size, 0));
  } catch { /* keep estimate */ }
  try {
    const root = path.parse(d).root || 'C:\\';
    const st = fs.statfsSync(root);
    available = core.formatBytes(st.bavail * st.bsize);
  } catch { /* unknown */ }
  return { dest: d, required, available };
});
ipcMain.handle('setup:browse', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose install location', properties: ['openDirectory', 'createDirectory'],
    defaultPath: current || core.defaultInstallDir(process.env),
  });
  if (r.canceled || !r.filePaths[0]) return '';
  const picked = r.filePaths[0];
  return /vertex$/i.test(picked) ? picked : path.join(picked, 'Vertex');
});
ipcMain.handle('setup:install', async (e, opts) => install(opts, (d) => e.sender.send('setup:progress', d)));
ipcMain.on('setup:minimize', () => win && win.minimize());
ipcMain.on('setup:close', () => app.quit());
ipcMain.on('setup:finish', (_e, launch, dest) => { if (launch) launchVertex(dest); app.quit(); });

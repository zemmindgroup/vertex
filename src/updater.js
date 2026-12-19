'use strict';
/* Auto-update, two paths (backend first, as requested):
   1. Backend/MongoDB: GET /api/update-check?version= on startup and
      every 4 hours. If app_updates in MongoDB has a newer version,
      download VertexInstaller.exe in the background, then prompt
      "Restart to Update / Later". Restart runs the installer
      silently (/S, runAfterFinish relaunches Vertex) and quits.
   2. Fallback when no backend URL is configured: electron-updater
      against GitHub Releases (build.publish in package.json).
   User data in %APPDATA%\Vertex is never touched by updates.
   Failures never block the app; manual check reports honestly. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let state = { status: 'idle', version: null, error: null, progress: 0, receivedBytes: 0, totalBytes: 0 };
let downloadedInstaller = null;
let getWindowFn = null;
let telemetryRef = null;

function emit() {
  try {
    const win = getWindowFn && getWindowFn();
    if (win && !win.isDestroyed()) win.webContents.send('update:event', { ...state });
  } catch { /* renderer gone */ }
}
function setState(patch) { state = { ...state, ...patch }; emit(); }

async function downloadInstaller(url, destDir, version) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
  fs.mkdirSync(destDir, { recursive: true });
  const ext = process.platform === 'darwin' ? 'dmg' : 'exe';
  const dest = path.join(destDir, `Vertex-${version}.${ext}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let received = 0;
  let lastEmit = 0;
  let lastProgress = -1;
  setState({ status: 'downloading', progress: 0, receivedBytes: 0, totalBytes: total });
  const out = fs.createWriteStream(dest);
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    /* Throttle: a 200 MB installer arrives in thousands of chunks;
       emit at most ~4x/sec (or on each whole-percent change) so the
       main-UI progress banner stays smooth without flooding IPC. */
    const progress = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
    const now = Date.now();
    if (progress !== lastProgress || now - lastEmit >= 250) {
      lastProgress = progress; lastEmit = now;
      setState({ status: 'downloading', progress, receivedBytes: received, totalBytes: total });
    }
  }
  await new Promise((resolve, reject) => { out.end(resolve); out.on('error', reject); });
  if (received < 1024 * 1024) throw new Error('Downloaded installer looks incomplete');
  return dest;
}

async function promptRestart(app, dialog, version, mandatory) {
  const win = getWindowFn && getWindowFn();
  try {
    const { response } = await dialog.showMessageBox(win || undefined, {
      type: 'info', title: 'Vertex update ready',
      message: `Vertex ${version} is ready to install.`,
      detail: (mandatory ? 'This is an important update. ' : '') +
        'Restart Vertex to finish updating. Your chats, keys, MCP connections and settings stay as they are.',
      buttons: ['Restart to Update', 'Later'], defaultId: 0, cancelId: 1,
    });
    if (response === 0) installDownloaded(app);
  } catch { /* prompt failed; card in Settings still offers install */ }
}

function installDownloaded(app) {
  if (!downloadedInstaller || !fs.existsSync(downloadedInstaller)) {
    setState({ status: 'error', error: 'Downloaded installer not found. Check for updates again.' });
    return false;
  }
  try {
    if (process.platform === 'darwin') {
      // Mac: open the DMG so the user drags Vertex to Applications.
      const child = spawn('open', [downloadedInstaller], { detached: true, stdio: 'ignore' });
      child.unref();
      setState({ status: 'installing' });
      return true;
    }
    // NSIS silent install; runAfterFinish relaunches Vertex.
    const child = spawn(downloadedInstaller, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' });
    child.unref();
    setState({ status: 'installing' });
    setTimeout(() => app.quit(), 500);
    return true;
  } catch (e) {
    setState({ status: 'error', error: String((e && e.message) || e) });
    return false;
  }
}

async function checkBackendUpdate(app, dialog, manual) {
  const info = telemetryRef && await telemetryRef.updateCheck(app.getVersion());
  if (!info) {
    if (manual) setState({ status: 'error', error: 'Update server not reachable (backend not configured or offline).' });
    return { ok: false, reason: 'no-backend' };
  }
  // A failed check (DB down / HTTP error) is NOT "up to date".
  if (info.ok === false || info.db === false || info.updateAvailable === null) {
    const error = info.error || 'Update check failed (update server unavailable).';
    if (manual) setState({ status: 'error', error });
    return { ok: false, reason: 'update-check-failed', error, status: info.status || null };
  }
  if (info.updateAvailable && !info.downloadUrl) {
    const error = 'An update was published without a download for this platform.';
    if (manual) setState({ status: 'error', error });
    return { ok: false, reason: 'no-download-url', error };
  }
  if (!info.updateAvailable) {
    setState({ status: 'up-to-date', version: app.getVersion(), error: null, progress: 0, receivedBytes: 0, totalBytes: 0 });
    return { ok: true, updateAvailable: false, version: app.getVersion() };
  }
  setState({ status: 'downloading', version: info.latestVersion, progress: 0, receivedBytes: 0, totalBytes: 0, error: null });
  try {
    downloadedInstaller = await downloadInstaller(
      info.downloadUrl, path.join(app.getPath('userData'), 'updates'), info.latestVersion);
    setState({ status: 'downloaded', version: info.latestVersion, progress: 100, receivedBytes: state.totalBytes || state.receivedBytes });
    await promptRestart(app, dialog, info.latestVersion, info.mandatory);
    return { ok: true, updateAvailable: true, version: info.latestVersion };
  } catch (e) {
    setState({ status: 'error', error: String((e && e.message) || e) });
    if (manual || info.mandatory) {
      const win = getWindowFn && getWindowFn();
      try {
        const { response } = await dialog.showMessageBox(win || undefined, {
          type: 'warning', title: 'Vertex update failed',
          message: `Could not download Vertex ${info.latestVersion}.`,
          detail: `${state.error}\nYour current version keeps working.`,
          buttons: ['Retry', 'Later'], defaultId: 0, cancelId: 1,
        });
        if (response === 0) return checkBackendUpdate(app, dialog, true);
      } catch { /* ignore */ }
    }
    return { ok: false, reason: 'download-failed', error: state.error };
  }
}

function initElectronUpdaterFallback(app, dialog) {
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return null; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (info) => {
    setState({ status: 'downloading', version: info.version, progress: 0, receivedBytes: 0, totalBytes: 0, error: null });
  });
  autoUpdater.on('download-progress', (p) => {
    setState({ status: 'downloading', progress: Math.round(p.percent || 0),
      receivedBytes: p.transferred || 0, totalBytes: p.total || 0 });
  });
  autoUpdater.on('update-downloaded', async (info) => {
    setState({ status: 'downloaded', version: info.version, progress: 100 });
    const win = getWindowFn && getWindowFn();
    try {
      const { response } = await dialog.showMessageBox(win || undefined, {
        type: 'info', title: 'Vertex update ready',
        message: `Vertex ${info.version} has been downloaded.`,
        detail: 'Restart Vertex to finish updating. Your chats, keys and settings stay as they are.',
        buttons: ['Restart to Update', 'Later'], defaultId: 0, cancelId: 1,
      });
      if (response === 0) autoUpdater.quitAndInstall();
    } catch { /* installs on quit */ }
  });
  autoUpdater.on('error', () => { /* silent */ });
  return autoUpdater;
}

function initAutoUpdate(getWindow, telemetry) {
  const { app, dialog } = require('electron');
  getWindowFn = getWindow;
  telemetryRef = telemetry || null;
  if (!app.isPackaged) { setState({ status: 'dev' }); return; }
  const hasBackend = !!(telemetryRef && telemetryRef.getBackendUrl && telemetryRef.getBackendUrl());
  let fallback = null;
  let checkInFlight = null;
  const runCheck = async (manual) => {
    if (hasBackend) return checkBackendUpdate(app, dialog, manual);
    if (!fallback) fallback = initElectronUpdaterFallback(app, dialog);
    if (fallback) {
      try {
        const r = await fallback.checkForUpdates();
        if (manual && !(r && r.updateInfo && r.updateInfo.version !== app.getVersion())) {
          setState({ status: 'up-to-date', version: app.getVersion() });
        }
        return { ok: true, updateAvailable: !!(r && r.updateInfo) };
      } catch (e) {
        if (manual) setState({ status: 'error', error: String((e && e.message) || e) });
        return { ok: false, error: String((e && e.message) || e) };
      }
    }
    if (manual) setState({ status: 'error', error: 'No update source configured.' });
    return { ok: false, reason: 'no-source' };
  };
  /* Manual + automatic checks share one in-flight check/download.
     Without this, clicking Check while the startup check is already
     downloading the installer starts a second download to the same
     destination file and the two writers corrupt each other. */
  const check = (manual) => {
    if (!checkInFlight) {
      checkInFlight = runCheck(manual).finally(() => { checkInFlight = null; });
    }
    return checkInFlight;
  };
  module.exports._check = check;
  setTimeout(() => check(false), 15000);
  setInterval(() => check(false), 4 * 60 * 60 * 1000);
}

module.exports = {
  initAutoUpdate,
  checkForUpdates: (manual) => (module.exports._check
    ? module.exports._check(!!manual)
    : Promise.resolve({ ok: false, reason: 'not-initialized' })),
  installDownloaded: () => installDownloaded(require('electron').app),
  getState: () => ({ ...state }),
};

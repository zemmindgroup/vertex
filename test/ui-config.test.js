const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
const adapter = fs.readFileSync(path.join(root, 'renderer/adapter.js'), 'utf8');
const updater = fs.readFileSync(path.join(root, 'src/updater.js'), 'utf8');

test('mac universal build covers identical universal whisper binary via x64ArchFiles', () => {
  assert.equal(pkg.build.mac.x64ArchFiles, 'Contents/Resources/whisper/**');
  const { minimatch } = require('minimatch');
  assert.ok(minimatch('Contents/Resources/whisper/mac/whisper-cli', pkg.build.mac.x64ArchFiles, { matchBase: true }));
});

test('@ mention shows no files when no project is selected', () => {
  assert.match(html, /var fileIndex=\[\];/);
  assert.ok(!html.includes('var fileIndex=["src/'));
  assert.match(html, /function mentionMenu\(\)\{\s*if\(!state\.project\|\|!fileIndex\.length\)\{closeMenu\(\);return\}/);
  assert.match(html, /__vertexOnProjectSelect\(null\)/);
  assert.match(adapter, /dataset\.label === 'No Project'/);
  assert.match(adapter, /project = null; syncFileIndex\(\); syncFilesButton\(\);/);
});

test('top-menu Check for Updates runs the real updater, never a hardcoded toast', () => {
  assert.ok(!html.includes('Vertex 0.1.0 — you are up to date'));
  assert.ok(!html.includes('<h3>Vertex 0.1.0</h3>'));
  assert.match(html, /l==="Check for Updates"\)\{if\(window\.__vertexCheckForUpdates\)window\.__vertexCheckForUpdates\(\)/);
  assert.match(adapter, /window\.__vertexCheckForUpdates = async \(\) => \{/);
  assert.match(adapter, /const r = await V\.updates\.check\(\);/);
  assert.match(adapter, /updateUiState\.status === 'up-to-date'/);
  assert.match(updater, /let checkInFlight = null;/);
  assert.match(updater, /checkInFlight = runCheck\(manual\)\.finally/);
});

test('update download progress is visible on the main UI, not only Settings', () => {
  assert.match(adapter, /id = 'vxUpdateBanner'/);
  assert.match(adapter, /Downloading update…/);
  assert.match(adapter, /V\.updates\.onEvent\(\(st\) => paintUpdateBanner\(st\)\)/);
  assert.match(adapter, /Restart to Update/);
  assert.match(adapter, /fmtMB\(st\.receivedBytes\)/);
  assert.match(updater, /receivedBytes: received, totalBytes: total/);
  assert.match(updater, /download-progress/);
});

test('update banner has a cross close button that hides it without stopping the download', () => {
  assert.match(adapter, /id="vxUbClose" type="button" aria-label="Close"/);
  assert.match(adapter, /querySelector\('#vxUbClose'\)/);
  assert.match(adapter, /closeBtn\.addEventListener\('click'/);
  // dismissed downloading banner must not reappear on the next progress event
  assert.match(adapter, /updateWasDownloading = true;\s*\n\s*if \(updateBannerDismissedFor === dismissKey\) \{ el\.style\.display = 'none'; return; \}/);
});

test('first release version is 0.1.0', () => {
  assert.equal(pkg.version, '0.1.0');
});

test('Settings microphone list shows only real available devices, never hardcoded names', () => {
  assert.ok(!html.includes('Built-in Microphone'));
  assert.ok(!html.includes('Headset Microphone'));
  assert.match(html, /mic:\{options:\["System default"\]\}/);
  // adapter must be able to reach the dropdown definitions
  assert.match(html, /dropdownDefs:dropdownDefs/);
  assert.match(adapter, /navigator\.mediaDevices\.enumerateDevices\(\)/);
  assert.match(adapter, /d\.kind === 'audioinput'/);
  assert.match(adapter, /D\.dropdownDefs\.mic\.options = \['System default', \.\.\.labels\]/);
  // labels unlock: brief probe only when the dropdown is opened, not at startup
  assert.match(adapter, /refreshMicDeviceOptions\(true\)/);
  assert.match(adapter, /refreshMicDeviceOptions\(false\);/);
  assert.match(adapter, /addEventListener\('devicechange'/);
  assert.match(adapter, /No microphone found on this computer/);
});

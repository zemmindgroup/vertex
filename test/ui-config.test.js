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

test('release version is 0.1.1', () => {
  assert.equal(pkg.version, '0.1.1');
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

test('login: inline specific error, cancel while waiting, design never fake-signs-in in desktop', () => {
  assert.match(html, /id="loginError"/);
  assert.match(html, /id="loginCancelBtn"/);
  assert.match(html, /if\(window\.vertex\)return; \/\* adapter capture handler does real sign-in \*\//);
  assert.ok(!html.includes('sign-in is a mock'));
  assert.match(adapter, /showLoginError\(msg\)/);
  assert.match(adapter, /sign-in failed: ' \+ errText\(e\)/);
  assert.match(adapter, /timed out waiting for browser authorization/);
  assert.match(adapter, /V\.auth\.cancel/);
  assert.match(adapter, /loginAttempt\+\+/); // stale results ignored after cancel
  assert.ok(!adapter.includes("reject(new Error('Login failed. Please try again.'))"));
});

test('adapter startup: no undefined-id crash, no closeDeviceModal, Electron load failure is visible', () => {
  assert.ok(!adapter.includes('closeDeviceModal'));
  assert.ok(!/for \(const p of D\.providers\) \{[^}]*providerId === id/.test(adapter));
  assert.match(adapter, /Vertex could not start/);
  assert.match(adapter, /isElectron/);
});

test('no seeded fake data: projects, chats, keys, models, thread, demo OAuth, forward chat', () => {
  assert.match(html, /var projects=\[\];/);
  assert.match(html, /var conversations=\[\];/);
  assert.ok(!html.includes('demo@example.com'));
  assert.ok(!html.includes('navFwd'));
  assert.ok(!html.includes('Fixing TypeScript Children Error'));
  assert.ok(!html.includes('Worked for 4s'));
  assert.ok(!html.includes('my-app'));
  assert.match(html, /var custSkills=\[\];/);
  assert.ok(!html.includes('deploy-checklist'));
});

test('project rules save per project, folder row shows real path, add project uses folder picker', () => {
  assert.ok(!html.includes('Use TypeScript strict mode. Run the type check before finishing a task.</textarea>'));
  assert.match(html, /state\.projectRules\[name\]=ta\.value/);
  assert.match(html, /proj&&proj\.path\?proj\.path/);
  assert.match(html, /window\.__vertexOpenFolder/);
  assert.match(adapter, /window\.__vertexOpenFolder = openFolder/);
  assert.ok(!adapter.includes('#projectCreate'));
});

test('MCP: no invented tools/version, verified connect only, tool switches persist, test != add', () => {
  assert.match(html, /tools:\[\], \/\* real tools only/);
  assert.ok(!html.includes("version:\"1.0.0\""));
  assert.ok(!adapter.includes("'1.0.0'"));
  assert.match(adapter, /function verifiedMcpResult/);
  assert.match(adapter, /const verified = verifiedMcpResult\(res, ext\.name\)/);
  assert.match(html, /state\.mcpToolStates\[e\.id\]\[t\.name\]=t\.on/);
  assert.match(adapter, /mcpToolStates:/);
  assert.match(adapter, /test passed — not added yet/);
  assert.match(adapter, /custom-mcp-test-/);
  const m = adapter.match(/const DEFAULT_FREE_MCPS = \[([\s\S]*?)\];/);
  assert.equal((m[1].match(/'/g) || []).length / 2, 37);
});

test('quit/window menu is real via V.win', () => {
  assert.match(adapter, /window\.__vertexQuit = \(\) => \{ if \(V\.win\.quit\) V\.win\.quit\(\); else V\.win\.close\(\); \}/);
  assert.match(adapter, /window\.__vertexWindowAction/);
  assert.match(html, /window\.__vertexQuit\(\)/);
});

test('settings show saved values, honest mic/version text, preset labels match adapter', () => {
  assert.match(html, /state\.notifVolume/);
  assert.match(html, /state\.showProjectName!==false/);
  assert.ok(!html.includes('HTML preview'));
  assert.match(html, /"Unknown"\)/);
  for (const label of ['Turbo', 'Auto', 'Default', 'Request Review']) assert.ok(html.includes(label));
  assert.match(adapter, /version \|\| 'Unknown'/);
});

test('profile fallback is email/provider or Not signed in, never Vertex User or default Google', () => {
  assert.ok(!html.includes('Vertex User'));
  assert.ok(!adapter.includes('Vertex User'));
  assert.match(adapter, /function providerLabel/);
  assert.ok(!adapter.includes("prof.provider === 'github' ? 'GitHub' : 'Google'"));
});

test('background tasks/review/tasks show real data only, review is per chat, reject-all honest', () => {
  assert.match(html, /data-task-count hidden/);
  assert.match(html, /data-real-review/);
  assert.match(html, /data-real-tasks/);
  assert.match(adapter, /convId: currentConvId/);
  assert.match(adapter, /function visibleRealChanges/);
  assert.match(adapter, /could not be rolled back/);
  assert.ok(!adapter.includes('rolled back cleanly'));
  assert.ok(!adapter.includes('Indexing workspace'));
});

test('voice sends selected language and local Whisper works offline', () => {
  assert.match(adapter, /V\.voice\.transcribe\(btoa\(bin\), wavBlob\.type, D\.state\.voiceLangCode/);
  assert.ok(!adapter.includes('internet is required for voice'));
});

test('archive is not delete and auto-archive never deletes', () => {
  assert.match(adapter, /function archiveSavedConversation/);
  assert.match(adapter, /archivedConvIds:/);
  assert.match(html, /data-unarchive/);
  assert.ok(!/autoArchive[\s\S]{0,400}deleteConversation/.test(adapter.split('syncDesignLists();')[0].split('Auto-archive')[1] || ''));
});

test('delete account, custom provider and server card never fake success', () => {
  assert.match(adapter, /Account could not be deleted: ' \+ errText\(e\)/);
  assert.ok(!adapter.includes('try{ if(V.account&&V.account.delete) await V.account.delete(); }catch(e){}'));
  assert.match(adapter, /const res = await V\.providers\.test\(id, key, url\);/);
  assert.match(adapter, /was not returned by the provider, so it was not enabled/);
  assert.match(adapter, /Not verified yet/);
  assert.match(adapter, /page not verified yet/);
});

test('privacy text says data goes to chosen AI/MCP provider; thinking label is backend-driven', () => {
  assert.ok(!adapter.includes('never leave'));
  assert.match(adapter, /sent to the AI provider you choose/);
  assert.match(adapter, /Waiting for ' \+ sel\.model\.name/);
  assert.ok(!adapter.includes("'Thinking with '"));
});

test('installer is single-install: pinned guid, forced mode, idempotent PATH', () => {
  assert.equal(pkg.build.appId, 'com.vertex.desktop');
  assert.equal(pkg.build.nsis.guid, '194154ff-ea9c-57eb-84bf-f353ce6c2001');
  assert.equal(pkg.build.nsis.oneClick, false);
  assert.equal(pkg.build.nsis.perMachine, false);
  assert.equal(pkg.build.nsis.allowElevation, true);
  assert.equal(pkg.build.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.equal(pkg.build.nsis.artifactName, 'VertexInstaller.exe');
  assert.deepEqual(pkg.build.win.target[0].arch, ['x64', 'ia32']);
  const nsh = fs.readFileSync(path.join(root, 'build/installer.nsh'), 'utf8');
  for (const x of ['customInit', 'customInstallMode', 'isForceMachineInstall',
    'isForceCurrentInstall', 'VertexRemoveFromUserPath', 'VertexAddToUserPath',
    'VertexCleanStaleInstall', 'Delete all cache and data'])
    assert.ok(nsh.includes(x), `installer.nsh missing ${x}`);
  assert.ok(!nsh.includes('StrCpy $1 "$0;$INSTDIR"'), 'PATH must not be appended unconditionally');
  const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.match(main, /app\.requestSingleInstanceLock\(\)/);
  assert.match(main, /app\.on\('second-instance', \(_event, argv, workingDirectory\)/);
  assert.match(updater, /'\/S', '--updated', '--force-run'/);
});

test('update spawn EBUSY: busy installer is retried, never shown raw or as download failure', () => {
  // spawn errors are async: must listen, retry busy locks, quit only after real spawn
  assert.match(updater, /child\.once\('error'/);
  assert.match(updater, /child\.once\('spawn'/);
  assert.match(updater, /isBusyError\(e\) && attempt < 9/);
  assert.match(updater, /errorKind: 'install', error: friendlyError\(e, 'install'\)/);
  assert.ok(!updater.includes("error: String((e && e.message)"), 'raw spawn error must not reach the user');
  // download goes to a unique .part file, waits for close, renames with busy fallback
  assert.match(updater, /\.part`/);
  assert.match(updater, /out\.once\('close'/);
  assert.match(updater, /Vertex-\$\{version\}-\$\{Date\.now\(\)\}/);
  // already-downloaded installer for same version is reused, not re-downloaded
  assert.match(updater, /existingInstaller\(app, info\.downloadUrl, info\.latestVersion\)/);
  // UI labels install errors correctly and Retry reinstalls without re-downloading
  assert.match(adapter, /'Update install failed'/);
  assert.match(adapter, /st\.errorKind === 'install'\) V\.updates\.install\(\)/);
});

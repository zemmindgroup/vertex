const fs = require('fs');
const { test } = require('node:test');
const assert = require('node:assert');
const core = require('../installer/install-core');

test('silent update args: /S and --dir', () => {
  assert.equal(core.parseArgs(['/S']).silent, true);
  assert.equal(core.parseArgs(['--silent', '--dir=D:\\Vertex']).dir, 'D:\\Vertex');
  assert.equal(core.parseArgs(['/S', '/D=D:\\Apps\\Vertex']).dir, 'D:\\Apps\\Vertex');
  assert.equal(core.parseArgs(['--uninstall']).uninstall, true);
});
test('dest validation allows D drive, blocks data folder and bare drive', () => {
  assert.equal(core.validateDest('D:\\Vertex'), '');
  assert.equal(core.validateDest('C:\\Users\\x\\AppData\\Local\\Programs\\Vertex'), '');
  assert.match(core.validateDest('D:\\'), /folder inside/);
  assert.match(core.validateDest('C:\\Users\\x\\AppData\\Roaming\\Vertex'), /chats and keys/);
  assert.match(core.validateDest(''), /choose/);
});
test('data dir is %APPDATA%\\Vertex, default install is Local\\Programs', () => {
  const env = { APPDATA: 'C:\\Users\\x\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' };
  assert.match(core.dataDir(env), /Roaming[\\/]Vertex$/);
  assert.match(core.defaultInstallDir(env), /Local[\\/]Programs[\\/]Vertex$/);
});
test('registry commands point at chosen dest', () => {
  const cmds = core.registryCommands('D:\\Vertex', '0.1.0').flat().join(' ');
  assert.match(cmds, /D:\\Vertex\\Vertex\.exe/);
  assert.match(cmds, /Open with Vertex/);
  assert.match(cmds, /Uninstall Vertex\.exe.*--uninstall/);
});
test('grey icon used for shortcuts/registry, uninstaller complete', () => {
  const cmds = core.registryCommands('D:\\Vertex', '0.1.0').flat().join(' ');
  assert.match(cmds, /DisplayIcon \/d D:\\Vertex\\Vertex\.ico/);
  assert.match(cmds, /QuietUninstallString/);
  assert.match(core.shortcutScript('D:\\Vertex', true, true), /Vertex\.ico/);
  assert.match(core.removeFromPathScript('D:\\Vertex'), /SetEnvironmentVariable\('Path'/);
  assert.equal(core.UNINSTALL_KEYS.length, 3);
});
test('installer renderer script parses (Next button works)', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/../installer/renderer/index.html', 'utf8');
  const js = html.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(js); // throws on syntax error like missing async
  assert.match(js, /async function browse/);
});

test('payload listing treats resources/app.asar as a file (27% ENOENT regression)', () => {
  const os = require('os');
  const dir = fs.mkdtempSync(os.tmpdir() + '/vx-payload-');
  fs.mkdirSync(dir + '/resources', { recursive: true });
  fs.writeFileSync(dir + '/Vertex.exe', 'exe');
  fs.writeFileSync(dir + '/resources/app.asar', 'asar-bytes');
  const files = core.listFiles(fs, dir);
  const rels = files.map(f => f.rel.replace(/\\/g, '/')).sort();
  assert.deepEqual(rels, ['Vertex.exe', 'resources/app.asar']);
  const dest = dir + '-out'; fs.mkdirSync(dest + '/resources', { recursive: true });
  for (const f of files) fs.copyFileSync(f.src, dest + '/' + f.rel);
  assert.equal(fs.readFileSync(dest + '/resources/app.asar', 'utf8'), 'asar-bytes');
  // main.js must use original-fs so Electron does not intercept .asar
  const main = fs.readFileSync(__dirname + '/../installer/main.js', 'utf8');
  assert.match(main, /original-fs/);
});

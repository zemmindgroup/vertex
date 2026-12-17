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

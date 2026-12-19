const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
const adapter = fs.readFileSync(path.join(root, 'renderer/adapter.js'), 'utf8');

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

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseAttachment } = require('../src/files');

test('uploaded text file content is extracted for the model', () => {
  const parsed = parseAttachment({ name: 'notes.txt', mimeType: 'text/plain', base64: Buffer.from('hello vertex upload').toString('base64') });
  assert.strictEqual(parsed.kind, 'text');
  assert.match(parsed.text, /hello vertex upload/);
});
test('uploaded image becomes vision attachment', () => {
  const parsed = parseAttachment({ name: 'pic.png', mimeType: 'image/png', base64: Buffer.from([137,80,78,71]).toString('base64') });
  assert.strictEqual(parsed.kind, 'image');
  assert.ok(parsed.base64);
});
test('binary upload is flagged unsupported, not silently dropped', () => {
  const parsed = parseAttachment({ name: 'x.bin', mimeType: '', base64: Buffer.from([0,1,2,0]).toString('base64') });
  assert.strictEqual(parsed.kind, 'binary');
});
test('renderer keeps File object and passes attachments to real chat', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /file:f/);
  assert.match(html, /__vertexRealChat\(text,holder,lang,sentAttachments\)/);
});

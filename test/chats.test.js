'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createChatStore, MAX_MESSAGES_PER_CHAT } = require('../src/chats');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-chats-'));
}

test('chats: save/load roundtrip across store instances', () => {
  const dir = tempDir();
  const store = createChatStore(dir);
  const project = store.upsertProject({ name: 'my-app', path: '/tmp/my-app' });
  const conv = store.createConversation({ title: 'Hello world', projectName: 'my-app' });
  assert.equal(conv.projectId, project.id);
  store.appendMessage(conv.id, { role: 'user', text: 'hi there', ts: 1000 });
  store.appendMessage(conv.id, { role: 'assistant', text: '## Hello\n**bold** reply', ts: 2000 });

  const reopened = createChatStore(dir);
  const state = reopened.getState();
  assert.equal(state.projects.length, 1);
  assert.equal(state.projects[0].path, '/tmp/my-app');
  assert.equal(state.conversations.length, 1);
  assert.equal(state.conversations[0].title, 'Hello world');
  assert.deepEqual(
    state.conversations[0].messages.map((m) => [m.role, m.text]),
    [['user', 'hi there'], ['assistant', '## Hello\n**bold** reply']],
  );
});

test('chats: rename, pin, delete conversation and project cascade', () => {
  const dir = tempDir();
  const store = createChatStore(dir);
  store.upsertProject({ name: 'site', path: '/tmp/site' });
  const a = store.createConversation({ title: 'A', projectName: 'site' });
  const b = store.createConversation({ title: 'B', projectName: 'site' });
  store.renameConversation(a.id, 'A renamed');
  store.setPinned(a.id, true);
  assert.equal(store.deleteConversation(b.id), true);
  assert.equal(store.deleteConversation('missing'), false);

  let state = createChatStore(dir).getState();
  assert.equal(state.conversations.length, 1);
  assert.equal(state.conversations[0].title, 'A renamed');
  assert.equal(state.conversations[0].pinned, true);

  assert.equal(store.deleteProject('site'), true);
  state = createChatStore(dir).getState();
  assert.equal(state.projects.length, 0);
  assert.equal(state.conversations.length, 0);
});

test('chats: message cap, secret fields dropped, corrupt file tolerated', () => {
  const dir = tempDir();
  const store = createChatStore(dir);
  const conv = store.createConversation({ title: 'Cap' });
  for (let i = 0; i < MAX_MESSAGES_PER_CHAT + 5; i++) {
    store.appendMessage(conv.id, { role: 'user', text: 'm' + i, apiKey: 'sk-secret', ts: i });
  }
  const saved = store.getState().conversations[0];
  assert.equal(saved.messages.length, MAX_MESSAGES_PER_CHAT);
  assert.equal(saved.messages[0].text, 'm5');
  const raw = fs.readFileSync(path.join(dir, 'vertex-chats.json'), 'utf8');
  assert.ok(!raw.includes('sk-secret'));

  fs.writeFileSync(path.join(dir, 'vertex-chats.json'), '{not json');
  assert.deepEqual(createChatStore(dir).getState(), { projects: [], conversations: [] });
});

test('chats: message feedback (up/down/clear) persists across reload', () => {
  const dir = tempDir();
  const store = createChatStore(dir);
  const conv = store.createConversation({ title: 'Feedback chat' });
  store.appendMessage(conv.id, { role: 'user', text: 'hello', ts: 1000 });
  store.appendMessage(conv.id, { role: 'assistant', text: 'hi there', ts: 2000, provider: 'Groq', model: 'llama-3.3-70b' });

  assert.equal(createChatStore(dir).getState().conversations[0].messages[1].provider, 'Groq');
  assert.equal(createChatStore(dir).getState().conversations[0].messages[1].model, 'llama-3.3-70b');
  assert.ok(store.setMessageFeedback(conv.id, 1, 'up'));
  assert.equal(createChatStore(dir).getState().conversations[0].messages[1].feedback, 'up');

  assert.ok(store.setMessageFeedback(conv.id, 1, 'down'));
  assert.equal(createChatStore(dir).getState().conversations[0].messages[1].feedback, 'down');

  assert.ok(store.setMessageFeedback(conv.id, 1, null));
  assert.equal(createChatStore(dir).getState().conversations[0].messages[1].feedback, undefined);
});

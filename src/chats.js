'use strict';
/* Local chat persistence: userData/vertex-chats.json.
   Projects + conversations + messages only — never API keys/secrets.
   Corrupt/missing file -> start empty, never crash the app. */
const fs = require('fs');
const path = require('path');

const MAX_MESSAGES_PER_CHAT = 200;
const MAX_MESSAGE_CHARS = 100000;

function newId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
function cleanText(v, max) {
  return String(v == null ? '' : v).slice(0, max);
}
function sanitizeMessage(m) {
  if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
  const text = cleanText(m.text != null ? m.text : m.content, MAX_MESSAGE_CHARS);
  if (!text) return null;
  const fb = m.feedback === 'up' || m.feedback === 'down' ? m.feedback : undefined;
  return {
    role: m.role,
    text,
    ts: Number(m.ts) || Date.now(),
    ...(m.steps ? { steps: cleanText(m.steps, 2000) } : {}),
    ...(fb ? { feedback: fb } : {}),
    ...(m.provider ? { provider: cleanText(m.provider, 120) } : {}),
    ...(m.model ? { model: cleanText(m.model, 200) } : {}),
  };
}
function sanitizeConversation(c) {
  if (!c || !c.id) return null;
  const messages = (Array.isArray(c.messages) ? c.messages : [])
    .map(sanitizeMessage).filter(Boolean).slice(-MAX_MESSAGES_PER_CHAT);
  return {
    id: String(c.id),
    title: cleanText(c.title || 'New conversation', 200),
    projectId: c.projectId ? String(c.projectId) : null,
    projectName: c.projectName ? cleanText(c.projectName, 200) : null,
    pinned: !!c.pinned,
    ...(c.manualTitle ? { manualTitle: true } : {}),
    ...(c.autoTitled ? { autoTitled: true } : {}),
    createdAt: Number(c.createdAt) || Date.now(),
    updatedAt: Number(c.updatedAt) || Number(c.createdAt) || Date.now(),
    messages,
  };
}
function sanitizeProject(p) {
  if (!p || !p.id || !p.name) return null;
  return {
    id: String(p.id),
    name: cleanText(p.name, 200),
    path: p.path ? cleanText(p.path, 2000) : null,
    createdAt: Number(p.createdAt) || Date.now(),
    updatedAt: Number(p.updatedAt) || Number(p.createdAt) || Date.now(),
  };
}

function createChatStore(userDataDir) {
  const file = path.join(userDataDir, 'vertex-chats.json');
  let data = { projects: [], conversations: [] };
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      data = {
        projects: (Array.isArray(parsed.projects) ? parsed.projects : []).map(sanitizeProject).filter(Boolean),
        conversations: (Array.isArray(parsed.conversations) ? parsed.conversations : [])
          .map(sanitizeConversation).filter(Boolean),
      };
    }
  } catch { /* corrupt file -> start fresh */ }

  function save() {
    fs.mkdirSync(userDataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }
  const findConv = (id) => data.conversations.find((c) => c.id === id) || null;
  const findProject = (id) => data.projects.find((p) => p.id === id) || null;

  return {
    getState() {
      return JSON.parse(JSON.stringify(data));
    },
    upsertProject({ id, name, path: projectPath } = {}) {
      if (!name) throw new Error('Project name is required.');
      let project = (id && findProject(id))
        || data.projects.find((p) => projectPath && p.path === projectPath)
        || data.projects.find((p) => p.name === name);
      if (!project) {
        project = sanitizeProject({
          id: id || newId('proj_'), name, path: projectPath || null,
          createdAt: Date.now(), updatedAt: Date.now(),
        });
        data.projects.unshift(project);
      } else {
        project.name = cleanText(name, 200);
        if (projectPath) project.path = cleanText(projectPath, 2000);
        project.updatedAt = Date.now();
      }
      save();
      return { ...project };
    },
    deleteProject(idOrName) {
      const project = findProject(idOrName) || data.projects.find((p) => p.name === idOrName);
      if (!project) return false;
      data.projects = data.projects.filter((p) => p.id !== project.id);
      data.conversations = data.conversations.filter(
        (c) => c.projectId !== project.id && c.projectName !== project.name,
      );
      save();
      return true;
    },
    createConversation({ title, projectId, projectName } = {}) {
      const project = (projectId && findProject(projectId))
        || (projectName && data.projects.find((p) => p.name === projectName))
        || null;
      const conv = sanitizeConversation({
        id: newId('conv_'),
        title: title || 'New conversation',
        projectId: project ? project.id : (projectId || null),
        projectName: project ? project.name : (projectName || null),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
      });
      data.conversations.unshift(conv);
      save();
      return JSON.parse(JSON.stringify(conv));
    },
    renameConversation(id, title, opts = {}) {
      const conv = findConv(id);
      if (!conv || !String(title || '').trim()) return null;
      conv.title = cleanText(String(title).trim(), 200);
      if (opts && opts.auto) conv.autoTitled = true;
      else conv.manualTitle = true;
      conv.updatedAt = Date.now();
      save();
      return JSON.parse(JSON.stringify(conv));
    },
    setPinned(id, pinned) {
      const conv = findConv(id);
      if (!conv) return null;
      conv.pinned = !!pinned;
      save();
      return JSON.parse(JSON.stringify(conv));
    },
    deleteConversation(id) {
      const before = data.conversations.length;
      data.conversations = data.conversations.filter((c) => c.id !== id);
      if (data.conversations.length === before) return false;
      save();
      return true;
    },
    appendMessage(id, message) {
      const conv = findConv(id);
      if (!conv) return null;
      const msg = sanitizeMessage(message);
      if (!msg) return null;
      conv.messages.push(msg);
      if (conv.messages.length > MAX_MESSAGES_PER_CHAT) {
        conv.messages = conv.messages.slice(-MAX_MESSAGES_PER_CHAT);
      }
      conv.updatedAt = msg.ts;
      // Keep most-recently-used chats first in the sidebar.
      data.conversations = [conv, ...data.conversations.filter((c) => c.id !== id)];
      save();
      return JSON.parse(JSON.stringify(conv));
    },
    setMessageFeedback(id, index, feedback) {
      const conv = findConv(id);
      if (!conv || !Array.isArray(conv.messages)) return null;
      const idx = Number(index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= conv.messages.length) return null;
      const fb = feedback === 'up' || feedback === 'down' ? feedback : null;
      if (fb) conv.messages[idx].feedback = fb;
      else delete conv.messages[idx].feedback;
      save();
      return JSON.parse(JSON.stringify(conv));
    },
  };
}

module.exports = { createChatStore, MAX_MESSAGES_PER_CHAT };

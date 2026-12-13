'use strict';
/* Record-first dictation engine.
   Renderer records audio (MediaRecorder: mic click = start, click = stop),
   main process transcribes. Engine order:
   1. Bundled local whisper.cpp + ggml-base model (free, offline, works
      immediately — no key, no download prompt). Optional ggml-small
      model can be downloaded in Settings for better accuracy.
   2. User's Groq key (whisper-large-v3-turbo).
   3. User's OpenAI key (whisper-1).
   Web SpeechRecognition is never used in the desktop app. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { transcribeWithKey } = require('./providers');

function localWhisperPaths(userDataDir) {
  const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const plat = process.platform === 'win32' ? 'win' : 'linux';
  const roots = [
    process.resourcesPath ? path.join(process.resourcesPath, 'whisper') : null, // packaged app
    path.join(__dirname, '..', 'build', 'whisper'), // dev checkout
    path.join(userDataDir, 'whisper'),
  ].filter(Boolean);
  let bin = null;
  for (const root of roots) {
    const cand = path.join(root, plat, exe);
    if (fs.existsSync(cand)) { bin = cand; break; }
    const flat = path.join(root, exe);
    if (fs.existsSync(flat)) { bin = flat; break; }
  }
  // Optional better model downloaded in Settings wins over bundled base.
  let model = null;
  const userModel = path.join(userDataDir, 'whisper', 'ggml-small.bin');
  if (fs.existsSync(userModel)) model = userModel;
  if (!model) {
    for (const root of roots) {
      const cand = path.join(root, 'ggml-base.bin');
      if (fs.existsSync(cand)) { model = cand; break; }
    }
  }
  return { bin, model };
}

function transcribeLocal(bin, model, audioBuffer, language) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-voice-'));
    const wav = path.join(tmp, 'dictation.wav');
    fs.writeFileSync(wav, audioBuffer);
    const lang = !language || language === 'ur-Latn' ? 'auto' : language.split('-')[0];
    const proc = spawn(bin, ['-m', model, '-f', wav, '-l', lang, '-nt', '-np'], { windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', reject);
    proc.on('close', (code) => {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (code !== 0) reject(new Error('Local Whisper failed: ' + err.slice(0, 200)));
      else resolve(out.trim());
    });
  });
}

async function transcribe({ store, userDataDir, audioBase64, mimeType, language }) {
  const audio = Buffer.from(audioBase64, 'base64');
  if (!audio.length) throw new Error('No audio was recorded.');
  // Silent enhancement: if the user already saved a Groq/OpenAI key, the
  // Whisper API usually gives better Urdu/Hindi accuracy. Any failure
  // falls back to the bundled local model without bothering the user.
  for (const id of ['groq', 'openai']) {
    const key = store.getProviderKey(id);
    if (key) {
      try {
        return { text: await transcribeWithKey(id, key, audio, mimeType, language), engine: id + '-whisper' };
      } catch { /* fall through to local */ }
    }
  }
  const local = localWhisperPaths(userDataDir);
  if (local.bin && local.model) {
    return { text: await transcribeLocal(local.bin, local.model, audio, language), engine: 'local-whisper' };
  }
  throw new Error('Voice model is missing from this install. Reinstall Vertex, or add a Groq/OpenAI key in Settings > Providers & API Keys.');
}

module.exports = { transcribe, localWhisperPaths };

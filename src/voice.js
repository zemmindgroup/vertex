'use strict';
/* Record-first dictation engine.
   Renderer records audio (MediaRecorder: mic click = start, click = stop),
   normalizes volume + trims silence, and main process transcribes.
   Engine order:
   1. User's Gemini key (native multimodal audio — highest accuracy for
      English, Urdu, Roman Urdu, Hindi, and mixed developer speech).
   2. User's Groq key (whisper-large-v3-turbo) or OpenAI key (whisper-1).
   3. Bundled local whisper.cpp + ggml-small / ggml-base model (offline).
   Web SpeechRecognition is never used in the desktop app. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { transcribeWithKey, transcribeWithGemini } = require('./providers');

function localWhisperPaths(userDataDir) {
  const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const plat = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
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

function pickGeminiAudioModel(store) {
  const rec = store.getProviderRecord ? store.getProviderRecord('gemini') : {};
  // ONLY a model the user fetched and enabled. No disabled model and
  // no hardcoded fallback name may be used for transcription.
  const enabled = (rec.models || []).filter((m) => m && m.on && m.id).map((m) => m.id);
  return enabled.find((id) => /flash/i.test(id)) || enabled[0] || null;
}

function transcribeLocal(bin, model, audioBuffer, language) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vertex-voice-'));
    const wav = path.join(tmp, 'dictation.wav');
    fs.writeFileSync(wav, audioBuffer);
    const lang = !language || language === 'auto'
      ? 'auto'
      : language === 'ur-Latn' ? 'ur' : language.split('-')[0];
    const prompt = language === 'ur-Latn'
      ? 'Roman Urdu and English: Expo Go, terminal, QR code, React, GitHub, API.'
      : 'Developer speech: Expo Go, terminal, QR code, React, Node.js, GitHub, API.';
    const proc = spawn(bin, ['-m', model, '-f', wav, '-l', lang, '--prompt', prompt, '-nt', '-np'], { windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { try { proc.kill(); } catch {} reject(new Error('Voice transcription timed out. Try a shorter recording.')); }, 120000);
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      fs.rmSync(tmp, { recursive: true, force: true });
      if (code !== 0) reject(new Error('Local Whisper failed: ' + err.slice(0, 200)));
      else resolve(out.trim());
    });
  });
}

async function transcribe({ store, userDataDir, audioBase64, mimeType, language }) {
  const audio = Buffer.from(audioBase64, 'base64');
  if (!audio.length) throw new Error('No audio was recorded.');

  // 1. Gemini native multimodal audio (best for English, Urdu, Roman Urdu & mixed tech speech).
  const geminiKey = store.getProviderKey('gemini');
  const geminiModel = geminiKey ? pickGeminiAudioModel(store) : null;
  if (geminiKey && geminiModel) {
    try {
      const text = await transcribeWithGemini(geminiKey, geminiModel, audioBase64, mimeType || 'audio/wav', language);
      if (text) return { text, engine: 'gemini-audio', model: geminiModel };
    } catch { /* fall through to Whisper */ }
  }

  // 2. Groq / OpenAI Whisper API.
  for (const id of ['groq', 'openai']) {
    const key = store.getProviderKey(id);
    if (key) {
      try {
        const text = await transcribeWithKey(id, key, audio, mimeType, language);
        if (text) return { text, engine: id + '-whisper' };
      } catch { /* fall through to local */ }
    }
  }

  // 3. Bundled local whisper.cpp fallback.
  const local = localWhisperPaths(userDataDir);
  if (local.bin && local.model) {
    const isWav = audio.length > 44 && audio.toString('ascii', 0, 4) === 'RIFF';
    if (!isWav) throw new Error('Recording could not be converted to WAV for the local voice model. Try again.');
    const text = await transcribeLocal(local.bin, local.model, audio, language);
    if (!text) throw new Error('No speech was detected. Press the mic and speak clearly.');
    return { text, engine: 'local-whisper' };
  }
  if (geminiKey && !geminiModel) {
    throw new Error('Voice needs an enabled Gemini model: fetch Gemini models in Settings > Providers & API Keys and turn one on, or add a Groq/OpenAI key.');
  }
  if (geminiKey) {
    throw new Error('Could not hear you clearly. Move closer to the microphone and try again.');
  }
  if (local.bin && !local.model) {
    throw new Error('Voice model is not included in this lite build. Add a Gemini, Groq, or OpenAI key in Settings > Providers & API Keys.');
  }
  throw new Error('Voice model is missing from this install. Add a Gemini, Groq, or OpenAI key in Settings > Providers & API Keys.');
}

module.exports = { transcribe, localWhisperPaths, pickGeminiAudioModel };

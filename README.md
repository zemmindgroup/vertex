# Vertex — Desktop App (Milestone 1: Walking Skeleton)

Vertex is a desktop AI development agent with **no built-in AI**. The app
ships completely empty: no AI model, no demo conversations, no seeded
projects. The user adds their own API key (BYOK), enables their own models,
and only those models appear in chat.

The one bundled model is **Whisper base (voice only)** so dictation is free,
offline and works immediately — it is not a chat/AI model.

## Run on Windows (development)

Requirements: Node.js 20+ and Git.

```powershell
cd vertex-app
npm install
npm start
```

First open shows the login page (Continue with Google / GitHub — mock
auto-login in Milestone 1). Then:

1. Settings > Providers & API Keys — paste your key, it is tested for real,
   models are fetched from the provider, enable the ones you want.
2. Open a project folder (New Project / Add Folder) — real file tree,
   real file and image previews.
3. Chat with the selected model. Type `run: <command>` in chat to run a
   terminal command behind an approval card (Deny / Allow Once /
   Allow in This Chat), or use the Terminal panel directly.
4. Voice: click the mic, speak, click again to stop. Audio is recorded
   first, then transcribed locally by the bundled Whisper base model in
   the selected language. No key, no download prompt, no repeated
   permission. If a Groq/OpenAI key is already saved, its Whisper API is
   used silently for better accuracy, falling back to local on any error.
   Settings > General > Voice model offers an optional Small model
   download (488 MB) for users who want better accuracy.
5. Customizations / MCP: Add opens a connect page — open the service
   website, log in there, press Allow, and it is marked connected
   (persisted). A real MCP client (tool discovery + tool calls) is
   Milestone 2; Milestone 1 does not fake tool execution.

## Build the Windows installer

```powershell
npm run dist:win
```

This uses electron-builder (NSIS) and bundles the Whisper base model
(`build/whisper/ggml-base.bin`, ~142 MB) plus the Windows whisper.cpp
binary (`build/whisper/win/`) as extra resources, so dictation works
offline from first launch. The installer is unsigned in Milestone 1 —
Windows SmartScreen will warn until a code-signing certificate is added
(Milestone 3). The installer was **not** built in the Linux dev
environment; build it on Windows.

## Architecture

- `src/main.js` — Electron main: frameless window (Vertex custom window
  controls), IPC, folder dialog, terminal, MCP auth URLs.
- `src/preload.js` — the only renderer bridge (`window.vertex`);
  raw API keys never return to the renderer.
- `src/store.js` — settings in `userData/vertex-settings.json`; provider
  keys encrypted with Electron `safeStorage` (OS keychain) when available.
- `src/providers.js` — real provider APIs: OpenAI-compatible
  (Groq, OpenAI, xAI, OpenRouter, DeepSeek, Mistral, Together, Fireworks,
  custom), Gemini, Anthropic, Cohere, Ollama. Test connection and model
  fetching hit the real endpoints.
- `src/files.js` — real project tree and file/image reading, path-guarded
  to the project folder.
- `src/voice.js` — record-first dictation transcription: bundled local
  whisper.cpp first-class, Groq/OpenAI Whisper as silent enhancement.
  Web SpeechRecognition is never used.
- `renderer/index.html` — the approved design, generated from the design
  export by `scripts/build-renderer.py` (small explicit patches).
- `renderer/adapter.js` — wires design mocks to the real backend and
  enforces the empty first run.

After a new design export, regenerate the renderer:

```powershell
python scripts/build-renderer.py path\to\vertex-software-design.html
```

## What is real vs mock in Milestone 1

Real: window controls, settings/key persistence, provider test + model
fetch, chat round-trip to the user's provider, project folder + file
tree + previews, terminal commands, approval card for chat-triggered
commands, offline voice dictation, MCP connected state persistence.

Mock / not yet: Google/GitHub login (auto-login; real OAuth later),
MCP tool execution (Milestone 2), agent file editing/scaffolding
(Milestone 2), chat streaming token-by-token (reply is complete, then
revealed), conversation persistence across restarts, signed installer.

## Tests

```powershell
npm test        # provider request builders + encrypted store (mocked fetch)
npm run check   # syntax-check all JS
```

Verified during development: unit tests pass; Electron app launches
headless (Xvfb) to the login screen with an empty model selector
("Select model", zero projects); bundled whisper.cpp + base model
transcribed a sample WAV correctly offline.

## Next milestones

- M2 Agent engine: file tools with diffs/checkpoints, scaffolding,
  dev-server management, real MCP client with per-tool approval.
- M3 Polish & installer: real OAuth, signed Windows installer, icon
  exports, trademark check ("Vertex AI" is a Google product name).

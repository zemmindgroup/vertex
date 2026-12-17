# Vertex Installer + Auto-Update

## What the installer does
- File users download: **VertexInstaller.exe** — Vertex's own custom
  setup app (`installer/`), matching the approved design exactly:
  white window, steps rail with ticks (Welcome -> License -> Location
  -> Options -> Ready -> Installing -> Finish), Google Sans, real
  Vertex logo, lime buttons. No website opens after install.
- Location step: user picks any folder/drive (Browse button, e.g.
  `D:\Vertex`); program files go there. Default per-user, no admin:
  `%LOCALAPPDATA%\Programs\Vertex`.
- Data/history/cache/chats/keys/MCP tokens always stay in
  `%APPDATA%\Vertex` (like Antigravity) — install, update and
  uninstall never delete it.
- Options: Desktop + Start Menu shortcuts, "Open with Vertex"
  Explorer context menu (files and folders), Add to PATH.
  Uninstaller in Settings > Apps > Vertex (keeps %APPDATA% data).
- Silent mode for auto-update: `VertexInstaller.exe /S` reinstalls
  over the previous location (remembered in
  `%APPDATA%\Vertex\install.json`) and relaunches Vertex.
- How it is built: GitHub Actions builds the Vertex app
  (`electron-builder --win dir`), stages it as `installer/payload`,
  then packages the custom installer as a single portable
  `VertexInstaller.exe` with the payload inside.
- Code signing: the EXE is unsigned until a code-signing certificate
  is bought; Windows SmartScreen will warn ("More info" -> "Run
  anyway"). Signing cannot be faked — it needs a real certificate.

## Auto-update (like Antigravity/VS Code)
Primary path (MongoDB flag): when a backend URL is configured
(`VERTEX_BACKEND_URL` env or Settings `backendUrl`), Vertex calls
`GET /api/update-check?version=` shortly after startup and every
4 hours. The backend reads the latest `app_updates` record in
MongoDB; if newer, Vertex downloads VertexInstaller.exe in the
background (progress in Settings > Updates & privacy), then asks
"Restart to Update / Later". Restart runs the installer silently
and relaunches Vertex; data in %APPDATA%\Vertex is preserved.
Download/install failure shows Retry and keeps the old version.
Manual "Check for updates" is in Settings.

Fallback (no backend URL): electron-updater checks GitHub Releases
(zemmindgroup/vertex) on the same schedule. Note: repo is private,
so for public users publish releases somewhere reachable (public
repo/server) or use the backend path. Code signing is recommended;
unsigned builds show SmartScreen.

## How to publish an update
1. Bump `version` in package.json (e.g. 0.1.0 -> 0.1.1).
2. Commit + push, then tag: `git tag v0.1.1 && git push --tags`
   (or run "Build Vertex Installer" workflow manually for a test build).
3. GitHub Actions (windows-latest) builds VertexInstaller.exe and, on a
   tag, publishes the GitHub Release with VertexInstaller.exe.
   (Workflow file: docs/build-installer.yml.txt — copy it to
   .github/workflows/build-installer.yml in the repo; the GitHub
   connector cannot push workflow files.)
4. Upload VertexInstaller.exe to the download source, then update the
   `app_updates` record in MongoDB (version, downloadUrl,
   releaseNotes, mandatory, releaseDate).
5. Installed Vertex apps see it within 4 hours / next launch, download
   in background and prompt "Restart to Update". New users just
   download VertexInstaller.exe from the release/website.

## Build locally on Windows
`npm install` then `npm run dist:installer` -> `installer/dist/VertexInstaller.exe`.
(Windows build; on Linux electron-builder needs Wine for the EXE icon/signing step.)

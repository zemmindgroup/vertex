# Vertex Installer + Auto-Update

## What the installer does
- File users download: **VertexInstaller.exe** (NSIS wizard, not one-click:
  Welcome -> License -> Destination -> Tasks -> Installing -> Finish,
  "Launch Vertex" checked; no website opens after install).
- Default install (per-user, no admin): `%LOCALAPPDATA%\Programs\Vertex`.
  Wizard allows changing folder / all-users (Program Files, admin prompt).
- Data/history/cache/chats/keys/MCP tokens: `%APPDATA%\Vertex`
  (app sets userData there). Updates and uninstall never delete it.
- Desktop + Start Menu shortcuts, "Open with Vertex" Explorer context
  menu (files and folders), install dir added to user PATH,
  standard Windows uninstaller (Settings > Apps > Vertex).
- Wizard font/design: NSIS uses the Windows system font (Segoe UI);
  Google Sans cannot be embedded in a standard NSIS wizard and the
  HTML installer mock (steps rail/custom checkboxes) cannot be matched
  exactly in NSIS. Icon, license text and lime branding via icon are
  applied; a fully custom wizard would need a custom installer app.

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
   tag, publishes the GitHub Release with latest.yml + blockmap.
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
`npm install` then `npm run dist:win` -> `dist/VertexInstaller.exe`.
(Linux needs Wine for NSIS; not available on the build VM used here.)

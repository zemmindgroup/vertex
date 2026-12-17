# Vertex Installer (default NSIS)

VertexInstaller.exe is the standard electron-builder NSIS wizard:
path selection, Desktop/Start Menu shortcuts, "Open with Vertex"
context menu, PATH entry, uninstaller in Settings > Apps.
Chats/keys/settings stay in %APPDATA%\Vertex and survive
update/uninstall. Grey-background V icon everywhere.

Build: `npm run dist:installer` -> `dist/VertexInstaller.exe`.
CI: copy docs/build-installer.yml.txt to
.github/workflows/build-installer.yml, run "Build Vertex Installer";
release asset: https://github.com/zemmindgroup/vertex/releases/download/latest/VertexInstaller.exe

Auto-update: app checks backend app_updates (MongoDB) on startup +
every 4h; newer version downloads VertexInstaller.exe in background,
"Restart to Update" runs it silently (/S) and relaunches.
Release: bump version in package.json, build, upload, update
app_updates record (version, downloadUrl, notes, mandatory).

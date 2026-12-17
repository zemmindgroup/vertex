# Vertex Backend (MongoDB analytics + update flag)

Deploy on Vercel (serverless, no card): import repo, Root Directory `backend`,
Framework Preset `Other`, no build command; `vercel.json` rewrites all routes
to `api/index.js`. Or Railway/Render: root directory `backend`, start `npm start`.
Environment variables (entered by the owner in the host dashboard only):
`MONGODB_URI` (Atlas connection string), optional `MONGODB_DB=vertex`, `PORT`.
The connection string must NEVER be in the desktop app or in GitHub.

Endpoints:
- `GET /health` — `{ ok, db }` (works even without DB configured)
- `POST /api/login` — upserts `users` (id, name, email, picture, provider,
  first/last seen, session count, app version, OS)
- `POST /api/usage` — inserts `usage_events` (provider/model, MCP/tool,
  session minutes, chat title only); session minutes add to
  `users.totalUsageMinutes`
- `GET /api/update-check?version=0.1.0` — reads latest `app_updates`
  record; returns updateAvailable + downloadUrl when newer

Collections: `users`, `usage_events`, `app_updates`
(`{ version, downloadUrl, releaseNotes, mandatory, releaseDate }` —
owner updates this one record to ship an update to all installs).

Never send API keys, tokens, chat content, code or prompts here;
the server strips forbidden fields recursively.

The app defaults to `https://vertex-backend-xi.vercel.app`
(overridable via `VERTEX_BACKEND_URL` env or Settings `backendUrl`).
If the backend is unreachable Vertex works fully offline.

## Admin / stats / feedback / updates
Set `ADMIN_TOKEN` in Vercel env (owner only, never in app/chat). Send header `x-admin-token: <token>`.
- `GET /api/stats` — users, downloads (website + first_run), usage, feedback good/bad + recent comments, latest update.
- `POST /api/admin/clear-users` — deletes users + usage_events (fresh login).
- `POST /api/admin/set-update` — body `{"version":"0.1.1","releaseNotes":"...","mandatory":false}`; downloadUrl defaults to GitHub Releases latest VertexInstaller.exe.
- `POST /api/feedback` — thumbs good/bad + comment (chat title only, never content).
- `POST /api/download` — website download counter.
Collections are created automatically on first write; if not visible in Atlas, refresh Browse Collections, database `vertex`.

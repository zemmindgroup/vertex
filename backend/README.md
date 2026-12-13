# Vertex Backend (MongoDB analytics)
Deploy on Render/Railway: root directory `backend`, start `npm start`.
Environment variables: `MONGODB_URI` (Atlas connection string), optional `MONGODB_DB=vertex`.
Collections: `users` (login info), `usage_events` (which API/MCP, minutes, chat titles only).
Never send API keys or chat content here.

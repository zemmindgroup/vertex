'use strict';
/* Vercel serverless entry point. All routes are rewritten here by
   backend/vercel.json; the actual logic lives in ../server.js and is
   shared with the long-running server (local / Render / Railway).
   MongoDB client is cached on `global` across warm invocations.
   Env: MONGODB_URI (required for DB), optional MONGODB_DB=vertex. */
const { createHandler, getDbCached } = require('../server');

module.exports = createHandler(getDbCached);

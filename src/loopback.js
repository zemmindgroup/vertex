'use strict';
/* Dual-stack loopback listener.
   OAuth redirects use http://localhost:<port>/callback, but on Windows
   "localhost" often resolves to IPv6 ::1 first. A server bound only to
   127.0.0.1 then gives ERR_CONNECTION_REFUSED in the browser even though
   it is running. Mirror the same handler on ::1 with the same port.

   Robustness rules (login must never get stuck on a half-open listener):
   - close() is idempotent and also closes the ::1 mirror.
   - close() before the server finishes listening wins: the mirror is
     never started and onListening is never called, so a cancelled login
     cannot pop the browser open afterwards.
   - onListening fires only once the mirror is bound (or known to be
     unavailable), so the browser cannot race ahead of the ::1 listener
     and hit ERR_CONNECTION_REFUSED. A short fallback timer guarantees
     onListening still fires if the mirror neither binds nor errors.
   - Keep-alive sockets left by the browser are reaped shortly after
     close() so the close callback cannot hang forever. */
const http = require('http');

function listenLoopback(server, onListening) {
  let mirror = null;
  let closed = false;
  let closeFinished = false;
  let notified = false;
  const closeCallbacks = [];

  const origClose = server.close.bind(server);

  function reapIdle() {
    // Only idle sockets are touched; a response still being written is
    // left alone. This just stops browser keep-alive from delaying the
    // server 'close' event (and our close callbacks) indefinitely.
    try { if (server.closeIdleConnections) server.closeIdleConnections(); } catch { /* noop */ }
    try { if (mirror && mirror.closeIdleConnections) mirror.closeIdleConnections(); } catch { /* noop */ }
  }

  function flushCloseCallbacks() {
    if (closeFinished) return;
    closeFinished = true;
    for (const cb of closeCallbacks.splice(0)) {
      try { cb(); } catch { /* a close callback must not break close */ }
    }
  }

  server.close = (cb) => {
    if (typeof cb === 'function') {
      if (closeFinished) process.nextTick(() => { try { cb(); } catch { /* noop */ } });
      else closeCallbacks.push(cb);
    }
    if (closed) return server;
    closed = true;
    if (mirror) {
      try { mirror.close(() => {}); } catch { /* noop */ }
    }
    try {
      // Callback fires with ERR_SERVER_NOT_RUNNING if we close before
      // listening or after an error; that is still "closed" for callers.
      origClose(() => flushCloseCallbacks());
    } catch {
      flushCloseCallbacks();
    }
    const reap = setTimeout(reapIdle, 250);
    if (reap.unref) reap.unref();
    // Absolute backstop: never leave close callbacks hanging.
    const backstop = setTimeout(flushCloseCallbacks, 2000);
    if (backstop.unref) backstop.unref();
    return server;
  };

  // If the main server errors (e.g. bind failure), take the mirror down
  // with it. Callers' own 'error' listeners still receive the event.
  server.on('error', () => {
    closed = true;
    if (mirror) { try { mirror.close(() => {}); } catch { /* noop */ } }
  });

  server.listen(0, '127.0.0.1', () => {
    if (closed) {
      // Cancelled/timed out before we finished binding: do not start the
      // mirror and do not notify (which would open the browser).
      try { origClose(() => flushCloseCallbacks()); } catch { flushCloseCallbacks(); }
      return;
    }
    const address = server.address();
    if (!address) return;
    const port = address.port;

    const notify = () => {
      if (notified || closed) return;
      notified = true;
      if (!onListening) return;
      try {
        const result = onListening(port);
        // Async onListening (MCP registration etc.): a rejection must not
        // become an unhandled rejection that kills the main process; the
        // caller owns reporting through its own promise. Swallow here
        // only if the caller did not already handle it — attaching this
        // catch marks it handled, and callers that care reject their own
        // outer promise inside the callback before rethrowing is not
        // possible, so they must handle errors themselves (auth does).
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (err) {
        try { server.close(); } catch { /* noop */ }
        if (server.listenerCount('error') > 1) server.emit('error', err);
      }
    };

    mirror = http.createServer();
    for (const fn of server.listeners('request')) mirror.on('request', fn);
    // IPv6 unavailable: IPv4 still works, and the browser can proceed.
    mirror.on('error', () => notify());
    try {
      mirror.listen(port, '::1', () => {
        if (closed) { try { mirror.close(() => {}); } catch { /* noop */ } return; }
        notify();
      });
    } catch {
      notify();
      return;
    }
    // Fallback: if the mirror neither binds nor errors promptly, proceed
    // on IPv4 alone rather than leaving login waiting forever.
    const fallback = setTimeout(notify, 300);
    if (fallback.unref) fallback.unref();
  });

  return server;
}

module.exports = { listenLoopback };

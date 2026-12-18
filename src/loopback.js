'use strict';
/* Dual-stack loopback listener.
   OAuth redirects use http://localhost:<port>/callback, but on Windows
   "localhost" often resolves to IPv6 ::1 first. A server bound only to
   127.0.0.1 then gives ERR_CONNECTION_REFUSED in the browser even though
   it is running. Mirror the same handler on ::1 with the same port. */
const http = require('http');

function listenLoopback(server, onListening) {
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const mirror = http.createServer();
    for (const fn of server.listeners('request')) mirror.on('request', fn);
    mirror.on('error', () => {}); // IPv6 unavailable: IPv4 still works
    mirror.listen(port, '::1');
    const origClose = server.close.bind(server);
    server.close = (cb) => { try { mirror.close(); } catch {} return origClose(cb); };
    if (onListening) onListening(port);
  });
}

module.exports = { listenLoopback };

'use strict';

const http = require('node:http');
const [mode] = process.argv.slice(2);
const { isManagedWebChild } = require('../../utils/webProcessSupervisor');
const send = data => {
  if (isManagedWebChild()) {
    process.send(data);
  }
};
const server = http.createServer((_req, res) => res.end('isolated lifecycle fixture'));

function hangJs() {
  // Block on this worker's JS thread without burning CPU; the other process
  // must still be able to force termination.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

function stop() {
  if (mode === 'blocked-drain' || mode === 'full-deadline' || mode === 'blocked-worker') {
    send({ type: 'drain-started', failed: false });
    hangJs();
  }
  if (mode === 'rollback') {
    send({ type: 'db-verified' }); // Stale/out-of-order event cannot cancel an armed rollback.
    setInterval(() => send({ type: 'drain-started', failed: true }), 15);
    return;
  }
  send({ type: 'drain-started', failed: mode === 'fatal-overlap' });
  server.close(() => {
    if (process.connected) {
      process.disconnect();
    }
    console.log(`Synthetic ${process.env.EVENTFLOW_PROCESS_TYPE || 'web'} exited on signal`);
  });
}

process.once('SIGTERM', stop);
process.once('SIGINT', stop);

if (mode === 'blocked-before-listener') {
  send({ type: 'fixture-mounted' });
  hangJs();
}
server.listen(0, '127.0.0.1', () => {
  if (mode === 'rollback') {
    send({ type: 'drain-started', failed: true });
  } else if (mode !== 'blocked-startup') {
    send({ type: 'db-verified' });
  }
  send({ type: 'fixture-mounted', port: server.address().port });
  console.log(`Synthetic ${process.env.EVENTFLOW_PROCESS_TYPE || 'web'} mounted`);
  if (mode === 'worker-exits') {
    server.close(() => {
      process.exitCode = 5;
    });
  }
  if (mode === 'blocked-startup' || mode === 'blocked-after-ready') hangJs();
});

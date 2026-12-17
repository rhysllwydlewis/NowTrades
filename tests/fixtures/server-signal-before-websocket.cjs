// Suspend the real server's optional WebSocket acquisition until its signal
// listeners dispatch. Other fixture database reads cannot use a real network.
const db = require('../../db');
const dbUnified = require('../../db-unified');
dbUnified.initializeDatabase = async () => 'mongodb';
dbUnified.getStatus = async () => ({ backend: 'mongodb', engine: 'postgresql', connected: true });
db.connect = async () => {
  throw Error('synthetic fixtures do not connect');
};
db.close = async () => {
  await new Promise(resolve => setImmediate(resolve));
  process.stdout.write('Synthetic post-verification shutdown completed\n');
};
let paused = false;
db.getDb = () => {
  if (paused || !new Error().stack.split('\n')[2]?.includes('/server-runtime.js:')) {
    return Promise.reject(Error('synthetic fixtures do not connect'));
  }
  paused = true;
  return new Promise(resolve => {
    process.once('SIGTERM', () => resolve({}));
    process.stdout.write('Synthetic WebSocket acquisition pending\n');
    process.kill(process.pid, 'SIGTERM');
  });
};

const wsPath = require.resolve('../../websocket-server-v2');
require(wsPath);
require.cache[wsPath].exports = class UnexpectedWebSocket {
  constructor() {
    process.stdout.write('Unexpected WebSocket initialisation after shutdown\n');
  }
};

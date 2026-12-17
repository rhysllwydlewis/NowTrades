'use strict';
// Routes and offline tests can load without opening a pool. A configured database
// can never silently switch to local storage on configuration or connection errors.
const configuration = require('./scripts/neon-adapter/config');
let adapter = null;
let failure = null;

async function connect() {
  try {
    adapter ||= require('./scripts/neon-adapter');
    const db = await adapter.connect();
    failure = null;
    return db;
  } catch (error) {
    failure = error.message;
    throw error;
  }
}

function getConnectionDetails(value) {
  const { url } = configuration(value);
  return { host: url.hostname, dbName: url.pathname.slice(1), engine: 'postgresql' };
}

function isMongoAvailable() {
  // Historic name: only the PostgreSQL compatibility interface is available.
  try {
    configuration();
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  connect,
  getDb: connect,
  getCollection: async name => (await connect()).collection(name),
  close: async () => {
    await adapter?.close();
    failure = null;
  },
  isConnected: () => adapter?.isConnected() || false,
  getConnectionState: () => (failure ? 'error' : adapter?.getConnectionState() || 'disconnected'),
  getConnectionError: () => failure || null,
  isMongoAvailable,
  getConnectionDetails,
  getClient: () => adapter?.getClient() || null,
};

'use strict';
// Routes and offline tests can load without opening a pool. A configured database
// can never silently switch to local storage on configuration or connection errors.
const configuration = require('./scripts/neon-adapter/config');
let adapter = null;
let failure = null;

function assertLocalPreviewConnection() {
  const configured = configuration();
  if (!configured.localPreview) {
    throw Error('Local Exchange requires an explicitly isolated PostgreSQL connection');
  }
  adapter ||= require('./scripts/neon-adapter');
  if (!adapter.matchesLocalPreviewConnection(configured)) {
    throw Error('Local Exchange cannot reuse a PostgreSQL connection from another environment');
  }
}

async function connect() {
  try {
    if (process.env.EXCHANGE_LOCAL_PREVIEW === 'true') {
      assertLocalPreviewConnection();
    } else {
      adapter ||= require('./scripts/neon-adapter');
      if (adapter.isLocalPreviewConnection()) {
        throw Error('Cannot reuse a local Exchange connection outside its isolated environment');
      }
    }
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
  assertLocalPreviewConnection,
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

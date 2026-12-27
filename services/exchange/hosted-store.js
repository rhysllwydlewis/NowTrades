'use strict';

// Hosted synthetic fixtures use their own logical PostgreSQL database, never the
// application's document collection or a browser/memory fallback.
const DB_NAME = 'nowtrades_exchange_preview';
let pool = null;
let initialized = false;
function unavailable() {
  return Object.assign(new Error('Exchange storage is unavailable.'), {
    code: 'EXCHANGE_STORAGE_UNAVAILABLE',
    status: 503,
  });
}
function dedicatedUrl(value, primary) {
  const url = new URL(value);
  const site = new URL(primary);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !url.password ||
    url.pathname !== `/${DB_NAME}` ||
    decodeURIComponent(site.pathname) === decodeURIComponent(url.pathname) ||
    url.hash
  ) {
    throw Error('A distinct dedicated Exchange PostgreSQL database is required');
  }
  // Do not pass operator search paths, libpq host overrides or arbitrary SSL options.
  url.search = '';
  url.searchParams.set('sslmode', 'verify-full');
  return url.toString();
}
async function initializeHostedStore(buildInitial, env = process.env) {
  if (
    initialized ||
    pool ||
    env.EXCHANGE_HOSTED_PREVIEW !== 'true' ||
    env.EXCHANGE_MODE !== 'sandbox' ||
    env.NODE_ENV !== 'development' ||
    env.NOWTRADES_PRIVATE_DEMO !== 'true' ||
    env.EXCHANGE_SIMULATOR !== 'disabled' ||
    env.EXCHANGE_LOCAL_PREVIEW === 'true'
  ) {
    throw Error('Hosted Exchange storage requires an isolated preview');
  }
  const { Pool } = require('pg');
  const connection = dedicatedUrl(env.EXCHANGE_HOSTED_DATABASE_URL, env.DATABASE_URL);
  const candidate = new Pool({
    connectionString: connection,
    max: 2,
    connectionTimeoutMillis: 12000,
    idleTimeoutMillis: 10000,
    enableChannelBinding: true,
  });
  candidate.on('error', () => {
    /* The next request fails closed if connectivity is lost. */
  });
  try {
    const identity = await candidate.query('SELECT current_database() AS name');
    if (identity.rows[0]?.name !== DB_NAME) {
      throw Error('Hosted Exchange database identity mismatch');
    }
    await candidate.query(`CREATE TABLE IF NOT EXISTS public.exchange_preview_state (
      id text PRIMARY KEY CHECK (id = 'aggregate-v1'),
      seq bigint NOT NULL CHECK (seq >= 0), data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object')
    )`);
    const existing = await candidate.query(
      "SELECT data FROM public.exchange_preview_state WHERE id = 'aggregate-v1'"
    );
    if (!existing.rowCount) {
      const data = await buildInitial();
      await candidate.query(
        "INSERT INTO public.exchange_preview_state(id, seq, data) VALUES('aggregate-v1', 0, $1::jsonb) ON CONFLICT (id) DO NOTHING",
        [JSON.stringify(data)]
      );
    }
    const verified = await candidate.query(
      "SELECT data FROM public.exchange_preview_state WHERE id = 'aggregate-v1'"
    );
    if (
      verified.rows[0]?.data?.domain?.sandbox !== true ||
      verified.rows[0]?.data?.domain?.schemaVersion !== 1 ||
      !verified.rows[0]?.data?.extras
    ) {
      throw Error('Missing hosted Exchange fixture');
    }
    pool = candidate;
    initialized = true;
  } catch (error) {
    await candidate
      .end()
      .catch(() => console.warn('Hosted Exchange candidate connection cleanup failed'));
    throw error;
  }
}
function hostedStoreReady() {
  return initialized && Boolean(pool);
}
function createHostedStore() {
  async function readRow() {
    if (!hostedStoreReady()) {
      throw unavailable();
    }
    try {
      const result = await pool.query(
        "SELECT data, seq FROM public.exchange_preview_state WHERE id = 'aggregate-v1'"
      );
      if (!result.rowCount) {
        throw unavailable();
      }
      return result.rows[0];
    } catch {
      throw unavailable();
    }
  }
  return {
    async read() {
      return (await readRow()).data;
    },
    async change(transform) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const row = await readRow();
        const { data, result, unchanged } = transform(row.data);
        if (unchanged) {
          return { data: row.data, result };
        }
        let write = null;
        try {
          write = await pool.query(
            "UPDATE public.exchange_preview_state SET data = $1::jsonb, seq = seq + 1 WHERE id = 'aggregate-v1' AND seq = $2",
            [JSON.stringify(data), row.seq]
          );
        } catch {
          throw unavailable();
        }
        if (write.rowCount === 1) {
          return { data, result };
        }
      }
      throw Object.assign(
        new Error('Another change is being saved. Retry with the same request ID.'),
        { status: 409, code: 'CONCURRENT_UPDATE' }
      );
    },
  };
}
async function closeHostedStore() {
  const connection = pool;
  initialized = false;
  pool = null;
  if (connection) {
    await connection.end();
  }
}
module.exports = {
  DB_NAME,
  dedicatedUrl,
  initializeHostedStore,
  hostedStoreReady,
  createHostedStore,
  closeHostedStore,
};

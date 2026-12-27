'use strict';

// One sandbox aggregate; CAS spans orders, reservations, casework and audit. The
// PostgreSQL adapter implements insertIfAbsent and updateOne under FOR UPDATE.
const COLLECTION = 'exchange_sandbox_v1';
const KEY = 'aggregate-v1';
function empty() {
  return {
    domain: require('../../lib/exchange-domain').createState(),
    extras: {
      memberships: [],
      applicationDrafts: [],
      profiles: [],
      cases: [],
      preferences: [],
      notificationReads: [],
      invites: [],
      saved: [],
      audit: [],
      requests: [],
    },
  };
}
function unavailable(message) {
  return Object.assign(new Error(message), { code: 'EXCHANGE_STORAGE_UNAVAILABLE', status: 503 });
}
function createStore(getCollection = () => require('../../db').getCollection(COLLECTION)) {
  const collection = async () => {
    try {
      return await getCollection();
    } catch {
      throw unavailable('Exchange storage is unavailable.');
    }
  };
  const load = async c => {
    let row = await c.findOne({ _id: KEY });
    if (!row) {
      // Dedicated adapter; never silently use JSON, browser or memory fallback.
      row = (await c.insertIfAbsent({ _id: KEY }, { _id: KEY, seq: 0, data: empty() })).document;
    }
    return row;
  };
  return {
    async read() {
      return (await load(await collection())).data;
    },
    async change(transform) {
      const records = await collection();
      for (let n = 0; n < 8; n++) {
        const row = await load(records);
        const { data, result, unchanged } = transform(row.data);
        if (unchanged) {
          return { data: row.data, result };
        }
        const write = await records.updateOne(
          { _id: KEY, seq: row.seq },
          { $set: { data }, $inc: { seq: 1 } }
        );
        if (write.matchedCount === 1) {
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
// Explicit injection in isolated tests only. The default router never selects it.
function createMemoryStore() {
  if (process.env.NODE_ENV !== 'test') {
    throw Error('Test-only Exchange store');
  }
  let data = empty();
  return {
    read() {
      try {
        return Promise.resolve(structuredClone(data));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    change(transform) {
      // Execute eagerly, like the former async method, and turn thrown errors
      // into Promise rejections without deferring the in-memory commit.
      return new Promise(resolve => {
        const outcome = transform(structuredClone(data));
        if (!outcome.unchanged) {
          data = structuredClone(outcome.data);
        }
        resolve({ data: structuredClone(data), result: structuredClone(outcome.result) });
      });
    },
  };
}
module.exports = { createStore, createMemoryStore, empty };

'use strict';

// Test-only bounded interface. The live adapter never imports or selects this module.
const { AsyncLocalStorage } = require('node:async_hooks');
const { isDeepStrictEqual } = require('node:util');
const { createRequire } = require('node:module');
const { BSON, ObjectId } = require('mongodb');
const { Query, update } = require('mingo');
createRequire(__filename)('mingo/init/system');

const DB = 'nowtrades_e2e'; // Existing adapter accepts only this disposable database name.
const USER = 'nt_row_slice_rehearsal';
const MAX_SCOPE_ROWS = 500;
const FILTER_OPS = new Set(['$eq', '$ne', '$in', '$nin', '$gt', '$gte', '$lt', '$lte', '$exists']);
const MUTATORS = new Set(['$set', '$unset', '$inc', '$setOnInsert']);
const BLOCKED_FIELDS = new Set(['__proto__', 'constructor', 'prototype']);

function unsupported(reason) {
  return Object.assign(new Error(`Unsupported fixture row operation: ${reason}`), {
    code: 'ROW_SLICE_UNSUPPORTED',
  });
}
function connection(env, legacy = false) {
  if (
    env.NODE_ENV !== 'test' ||
    env.NOWTRADES_ROW_SLICE_REHEARSAL !== 'true' ||
    (env.DATABASE_URL &&
      (!legacy || env.DATABASE_URL !== env.NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL)) ||
    env.MONGODB_URI ||
    env.MONGODB_LOCAL_URI ||
    Object.entries(env).some(([key, value]) => /^PG[A-Z_][A-Z0-9_]*$/iu.test(key) && value)
  ) {
    throw Error('Isolated row interface fixture environment required');
  }
  let url = null;
  try {
    url = new URL(env.NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL);
  } catch {
    throw Error('Invalid fixture database URL');
  }
  const port = Number(url.port);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== `/${DB}` ||
    url.username !== USER ||
    !Number.isInteger(port) ||
    port <= 1023 ||
    port === 5432 ||
    url.search ||
    url.hash ||
    decodeURIComponent(url.password).length < 24
  ) {
    throw Error('Only the dedicated high-port loopback interface fixture is permitted');
  }
  return {
    host: '127.0.0.1',
    port,
    database: DB,
    user: USER,
    password: decodeURIComponent(url.password),
    ssl: false,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    application_name: 'nowtrades-row-slice-rehearsal',
  };
}

async function verifyServer(db, cfg, empty = false) {
  const {
    rows: [server],
  } = await db.query(`
    SELECT current_database() db,current_user usr,host(inet_server_addr()) host,
      inet_server_port() port,current_setting('server_version_num')::integer version`);
  if (
    server.db !== DB ||
    server.usr !== USER ||
    server.host !== '127.0.0.1' ||
    server.port !== cfg.port ||
    server.version < 160000 ||
    server.version >= 170000
  ) {
    throw Error('Wrong fixture server');
  }
  if (empty) {
    const {
      rows: [existing],
    } = await db.query(`
      SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema','public')) schemas,
      EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') relations,
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') functions,
      EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public') types,
      EXISTS(SELECT 1 FROM pg_largeobject_metadata) large_objects`);
    if (Object.values(existing).some(Boolean)) {
      throw Error('Refusing nonempty fixture database');
    }
  }
}

const encode = value => BSON.EJSON.stringify(value, { relaxed: true });
const decode = value => BSON.EJSON.parse(value, { relaxed: true });
const clone = value => decode(encode(value));
const same = (a, b) =>
  isDeepStrictEqual(a, b) || (a instanceof ObjectId && b instanceof ObjectId && a.equals(b));
const scalarId = value => typeof value === 'string' || value instanceof ObjectId;
const lookupId = value => (value instanceof ObjectId ? value.toHexString() : value);

function plain(value) {
  if (value instanceof ObjectId) {
    return value.toHexString();
  }
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, plain(v)]));
}
function record(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}
function safeField(field) {
  if (
    typeof field !== 'string' ||
    !field.split('.').every(key => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !BLOCKED_FIELDS.has(key))
  ) {
    throw unsupported('invalid field/positional path');
  }
}
function validateValue(value) {
  if (
    value === null ||
    ['string', 'boolean'].includes(typeof value) ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    value instanceof ObjectId ||
    (value instanceof Date && Number.isFinite(value.getTime()))
  ) {
    return;
  }
  if (Array.isArray(value)) {
    value.forEach(validateValue);
    return;
  }
  if (record(value)) {
    for (const [key, v] of Object.entries(value)) {
      safeField(key);
      validateValue(v);
    }
    return;
  }
  throw unsupported('non-supported typed value');
}
function validateFilter(filter) {
  if (!record(filter)) {
    throw unsupported('filter must be an object');
  }
  for (const [field, condition] of Object.entries(filter)) {
    if (field === '$and' || field === '$or' || field === '$nor') {
      if (!Array.isArray(condition) || !condition.length) {
        throw unsupported('empty logical operator');
      }
      condition.forEach(validateFilter);
      continue;
    }
    safeField(field);
    if (record(condition) && Object.keys(condition).some(key => key.startsWith('$'))) {
      for (const [op, value] of Object.entries(condition)) {
        if (op === '$elemMatch') {
          // Bounded object-array predicate only; delegate correlation to the
          // same query interpreter as the legacy adapter. Never split into
          // independent field matches, which could authorise another element.
          if (
            field.includes('.') ||
            Object.keys(condition).length !== 1 ||
            !record(value) ||
            !Object.keys(value).length ||
            Object.keys(value).some(key => key.startsWith('$'))
          ) {
            throw unsupported('object-array $elemMatch predicate');
          }
          validateFilter(value);
          continue;
        }
        if (!FILTER_OPS.has(op)) {
          throw unsupported(op);
        }
        if ((op === '$in' || op === '$nin') && !Array.isArray(value)) {
          throw unsupported(op);
        }
        if (op === '$exists' && typeof value !== 'boolean') {
          throw unsupported(op);
        }
        validateValue(value);
      }
    } else {
      validateValue(condition);
    }
  }
}
function assertObjectElementArrays(doc, filter) {
  for (const [field, condition] of Object.entries(filter)) {
    if (['$and', '$or', '$nor'].includes(field)) {
      for (const clause of condition) {
        assertObjectElementArrays(doc, clause);
      }
      continue;
    }
    if (!record(condition) || !Object.hasOwn(condition, '$elemMatch')) {
      continue;
    }
    const values = doc[field];
    if (values === undefined || values === null) {
      continue;
    }
    // This fixture supports only arrays of ordinary objects. Reject a
    // selected candidate outside that shape before returning or mutating it.
    if (!Array.isArray(values) || !values.every(record)) {
      throw unsupported('malformed stored object-array candidate');
    }
    for (const value of values) {
      assertObjectElementArrays(value, condition.$elemMatch);
    }
  }
}
function normalizedLookup(filter) {
  const id = filter._id;
  if (scalarId(id)) {
    return lookupId(id);
  }
  if (record(id) && Object.keys(id).length === 1 && scalarId(id.$eq)) {
    return lookupId(id.$eq);
  }
  return null;
}
function validateOptions(opts, allowed) {
  if (!record(opts) || Object.keys(opts).some(key => !allowed.includes(key))) {
    throw unsupported('options');
  }
}
function validateSort(sort) {
  if (!record(sort)) {
    throw unsupported('sort');
  }
  for (const [key, d] of Object.entries(sort)) {
    safeField(key);
    if (d !== 1 && d !== -1) {
      throw unsupported('sort direction');
    }
  }
}
function validateProjection(projection) {
  if (!record(projection)) {
    throw unsupported('projection');
  }
  for (const [key, value] of Object.entries(projection)) {
    safeField(key);
    if (value !== 0 && value !== 1) {
      throw unsupported('projection expression');
    }
  }
}
function pagination(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_SCOPE_ROWS) {
    throw unsupported('pagination bound');
  }
  return value;
}
function nested(doc, path) {
  return path
    .split('.')
    .reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), doc);
}
function sortRows(a, b, sort) {
  for (const [key, dir] of Object.entries(sort)) {
    const x = nested(a, key),
      y = nested(b, key);
    if (same(x, y)) {
      continue;
    }
    if (x === null || x === undefined) {
      return -dir;
    }
    if (y === null || y === undefined) {
      return dir;
    }
    return (x < y ? -1 : 1) * dir;
  }
  return 0;
}
function validateChange(change) {
  if (!record(change) || !Object.keys(change).length) {
    throw unsupported('empty/pipeline/replacement update');
  }
  for (const [op, fields] of Object.entries(change)) {
    if (!MUTATORS.has(op) || !record(fields)) {
      throw unsupported(op);
    }
    for (const [field, value] of Object.entries(fields)) {
      safeField(field);
      const root = field.split('.')[0];
      if (['_id', 'tenantId', 'accountId'].includes(root)) {
        throw unsupported('immutable authority field');
      }
      if (op === '$inc' && (typeof value !== 'number' || !Number.isFinite(value))) {
        throw unsupported('non-numeric increment');
      }
      validateValue(value);
    }
  }
}
function applyChange(doc, change, inserting = false) {
  // Mingo's updater accepts only one operator at a time. Apply fields in
  // the existing adapter's order, validating against the evolving document.
  const next = clone(doc);
  const { $setOnInsert: onInsert, ...ops } = change;
  // Match the legacy modifier order and precedence.
  if (inserting && onInsert) {
    ops.$set = { ...onInsert, ...(ops.$set || {}) };
  }
  for (const [op, fields] of Object.entries(ops)) {
    for (const [field, value] of Object.entries(fields)) {
      let parent = next;
      for (const segment of field.split('.').slice(0, -1)) {
        parent = parent?.[segment];
        if (parent !== undefined && !record(parent)) {
          throw unsupported('non-object path parent');
        }
      }
      if (op === '$inc') {
        const previous = nested(next, field);
        if (
          previous !== undefined &&
          (typeof previous !== 'number' || !Number.isFinite(previous))
        ) {
          throw unsupported('non-numeric stored increment field');
        }
        if (!Number.isFinite((previous ?? 0) + value)) {
          throw unsupported('increment outside finite numeric range');
        }
      }
      const paths = update(next, { [op]: { [field]: value } });
      if (!Array.isArray(paths)) {
        throw unsupported('modifier result');
      }
    }
  }
  return next;
}

class FixtureCursor {
  constructor(run, opts) {
    validateOptions(opts, ['sort', 'skip', 'limit', 'projection']);
    this.run = run;
    this.order = {};
    this.offset = 0;
    this.maximum = 0;
    this.fields = {};
    for (const method of [
      'hint',
      'batchSize',
      'maxTimeMS',
      'collation',
      'allowDiskUse',
      'next',
      'hasNext',
      'forEach',
      'close',
    ]) {
      this[method] = () => {
        throw unsupported(`cursor ${method}`);
      };
    }
    this[Symbol.asyncIterator] = () => {
      throw unsupported('async cursor iteration');
    };
    if (opts.sort !== undefined) {
      this.sort(opts.sort);
    }
    if (opts.skip !== undefined) {
      this.skip(opts.skip);
    }
    if (opts.limit !== undefined) {
      this.limit(opts.limit);
    }
    if (opts.projection !== undefined) {
      this.project(opts.projection);
    }
  }
  sort(value) {
    validateSort(value);
    this.order = value;
    return this;
  }
  skip(value) {
    this.offset = pagination(value);
    return this;
  }
  limit(value) {
    this.maximum = pagination(value);
    return this;
  }
  project(value) {
    validateProjection(value);
    this.fields = value;
    return this;
  }
  async toArray() {
    let docs = await this.run();
    docs.sort((a, b) => sortRows(a, b, this.order));
    docs = docs.slice(this.offset, this.maximum ? this.offset + this.maximum : undefined);
    return Object.keys(this.fields).length
      ? docs.map(doc => new Query({}).find([doc], this.fields).all()[0])
      : docs;
  }
}

async function createFixtureRowDatabase(client, schema) {
  const cfg = connection(process.env, true);
  await verifyServer(client, cfg);
  if (!/^slice_rows_[a-f0-9]{32}$/.test(schema)) {
    throw unsupported('fixture schema');
  }
  const table = `"${schema}".documents`;
  await client.query(`
    CREATE SCHEMA "${schema}";
    CREATE TABLE ${table} (
      collection_name text NOT NULL,tenant_id text NOT NULL,account_id text NOT NULL,
      id_key jsonb NOT NULL,lookup_id text NOT NULL,
      ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
      revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
      document jsonb NOT NULL CHECK(jsonb_typeof(document)='object'),
      PRIMARY KEY(collection_name,id_key),
      CHECK(document ? '_id' AND document->'_id'=id_key),
      CHECK(document ? 'tenantId' AND jsonb_typeof(document->'tenantId')='string' AND document->>'tenantId'=tenant_id),
      CHECK(document ? 'accountId' AND jsonb_typeof(document->'accountId')='string' AND document->>'accountId'=account_id)
    );
    CREATE INDEX fixture_scope_lookup_idx ON ${table}(collection_name,tenant_id,account_id,lookup_id);
  `);
  const context = new AsyncLocalStorage();
  let activeToken = null;
  function access() {
    const token = context.getStore();
    if (token && token !== activeToken) {
      throw unsupported('expired transaction context');
    }
    if (activeToken && token !== activeToken) {
      throw unsupported('parallel operations on one fixture connection');
    }
  }
  async function transaction(fn) {
    access();
    if (activeToken && context.getStore() === activeToken) {
      return fn();
    }
    activeToken = {};
    try {
      await client.query('BEGIN');
      const result = await context.run(activeToken, fn);
      const completed = await client.query('COMMIT');
      if (completed.command !== 'COMMIT') {
        throw Object.assign(new Error('Fixture transaction rolled back'), {
          code: 'TRANSACTION_ROLLED_BACK',
        });
      }
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => null);
      if (error.code === '23505') {
        throw Object.assign(new Error('Duplicate key'), { code: 11000 });
      }
      throw error;
    } finally {
      activeToken = null;
    }
  }
  function collection(name, tenant, account) {
    if (
      typeof name !== 'string' ||
      !/^slice_[a-z0-9_]{1,80}$/.test(name) ||
      typeof tenant !== 'string' ||
      !tenant ||
      typeof account !== 'string' ||
      !account
    ) {
      throw unsupported('fixture collection or scope');
    }
    const scoped = [name, tenant, account];
    async function rows(filter, lock = false) {
      access();
      validateFilter(filter);
      const id = normalizedLookup(filter);
      const params = id === null ? scoped : [...scoped, id];
      const extra = id === null ? '' : ' AND lookup_id=$4';
      const result = await client.query(
        `
        SELECT id_key::text AS id_key,revision::text AS revision,document::text AS document
        FROM ${table} WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3${extra}
        ORDER BY ordinal LIMIT ${MAX_SCOPE_ROWS + 1}${lock ? ' FOR UPDATE' : ''}`,
        params
      );
      if (result.rows.length > MAX_SCOPE_ROWS) {
        throw unsupported('bounded scope exceeded');
      }
      const predicate = new Query(plain(filter), { scriptEnabled: false });
      return result.rows
        .map(row => ({ ...row, doc: decode(row.document) }))
        .filter(row => {
          if (!predicate.test(plain(row.doc))) {
            return false;
          }
          assertObjectElementArrays(row.doc, filter);
          return true;
        });
    }
    function prepareInsert(doc) {
      if (!record(doc) || doc.tenantId !== tenant || doc.accountId !== account) {
        throw unsupported('document scope');
      }
      if (doc._id === undefined) {
        doc._id = new ObjectId();
      }
      if (!scalarId(doc._id) || lookupId(doc._id).length > 200) {
        throw unsupported('ID type or length');
      }
      validateValue(doc);
    }
    async function checkCapacity(additions) {
      // The full fixture accepts at most the bounded number of documents per scope.
      const count = await client.query(
        `SELECT count(*)::integer n FROM ${table} WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3`,
        scoped
      );
      if (count.rows[0].n + additions > MAX_SCOPE_ROWS) {
        throw unsupported('bounded scope exceeded');
      }
    }
    async function insertPrepared(doc) {
      await client.query(
        `INSERT INTO ${table}(collection_name,tenant_id,account_id,id_key,lookup_id,document)
          VALUES($1,$2,$3,$4::jsonb,$5,$6::jsonb)`,
        [...scoped, encode(doc._id), lookupId(doc._id), encode(doc)]
      );
      return { acknowledged: true, insertedId: doc._id };
    }
    async function insert(doc) {
      prepareInsert(doc);
      await checkCapacity(1);
      return insertPrepared(doc);
    }
    async function insertIfAbsent(filter, document) {
      validateFilter(filter);
      // Only nonempty direct equality keys used by the bounded caller shapes.
      // No inferred insert values, operator expressions or cross-scope lookup.
      const fields = Object.entries(filter);
      if (
        !fields.length ||
        fields.some(
          ([field, value]) =>
            field.includes('.') ||
            !scalarId(value) ||
            !lookupId(value).length ||
            lookupId(value).length > 200
        )
      ) {
        throw unsupported('conditional insert requires direct scalar equality keys');
      }
      if (!record(document) || document.tenantId !== tenant || document.accountId !== account) {
        throw unsupported('document scope');
      }
      validateValue(document);
      if (!new Query(plain(filter), { scriptEnabled: false }).test(plain(document))) {
        throw unsupported('conditional insert document does not satisfy keys');
      }
      return await transaction(async () => {
        // Same natural-order return contract as legacy. A matching retry is
        // read-only; it does not replace the original document or revision.
        const existing = (await rows(filter, true))[0];
        if (existing) {
          return { inserted: false, document: existing.doc };
        }
        await insert(document);
        return { inserted: true, document: clone(document) };
      });
    }
    async function mutate(filter, change, opts, many, returnDoc = false) {
      validateFilter(filter);
      validateChange(change);
      validateOptions(
        opts,
        returnDoc
          ? [
              'sort',
              'upsert',
              'returnDocument',
              'returnOriginal',
              'includeResultMetadata',
              'projection',
            ]
          : ['sort', 'upsert']
      );
      if (opts.upsert !== undefined && typeof opts.upsert !== 'boolean') {
        throw unsupported('upsert option');
      }
      if (opts.returnDocument !== undefined && !['before', 'after'].includes(opts.returnDocument)) {
        throw unsupported('returnDocument');
      }
      for (const key of ['returnOriginal', 'includeResultMetadata']) {
        if (opts[key] !== undefined && typeof opts[key] !== 'boolean') {
          throw unsupported(key);
        }
      }
      if (opts.projection !== undefined) {
        validateProjection(opts.projection);
      }
      // Initial bounded slice: explicit scalar ID plus optional logical lease
      // predicate. Reject other field seeds rather than invent initial values.
      const upsertId = scalarId(filter._id) ? filter._id : filter._id?.$eq;
      if (
        opts.upsert &&
        (normalizedLookup(filter) === null ||
          Object.keys(filter).some(key => !['_id', '$and', '$or'].includes(key)))
      ) {
        throw unsupported('upsert requires explicit ID and optional logical predicates');
      }
      if (opts.sort !== undefined) {
        validateSort(opts.sort);
      }
      return await transaction(async () => {
        let matches = await rows(filter, true);
        if (opts.sort) {
          matches.sort((a, b) => sortRows(a.doc, b.doc, opts.sort));
        }
        if (!many) {
          matches = matches.slice(0, 1);
        }
        let modifiedCount = 0;
        let before = null;
        let after = null;
        let upsertedId = null;
        const prepared = matches.map(item => ({ item, next: applyChange(item.doc, change) }));
        for (const { item, next } of prepared) {
          if (before === null) {
            before = item.doc;
            after = next;
          }
          if (!same(item.doc, next)) {
            const result = await client.query(
              `UPDATE ${table} SET document=$1::jsonb,revision=revision+1
              WHERE collection_name=$2 AND tenant_id=$3 AND account_id=$4 AND id_key=$5::jsonb AND revision=$6::bigint`,
              [encode(next), ...scoped, item.id_key, item.revision]
            );
            if (result.rowCount !== 1) {
              throw Error('Unexpected fixture revision conflict');
            }
            modifiedCount++;
          }
        }
        if (!matches.length && opts.upsert) {
          after = applyChange(
            { _id: upsertId, tenantId: tenant, accountId: account },
            change,
            true
          );
          upsertedId = (await insert(after)).insertedId;
        }
        if (returnDoc) {
          const document =
            opts.returnDocument === 'after' || opts.returnOriginal === false ? after : before;
          const value =
            document && opts.projection && Object.keys(opts.projection).length
              ? new Query({}).find([document], opts.projection).all()[0] || null
              : document;
          return opts.includeResultMetadata
            ? {
                value,
                ok: 1,
                lastErrorObject: { updatedExisting: matches.length > 0, upserted: upsertedId },
              }
            : value;
        }
        return {
          acknowledged: true,
          matchedCount: matches.length,
          modifiedCount,
          upsertedId,
          upsertedCount: upsertedId ? 1 : 0,
        };
      });
    }
    async function remove(filter, many) {
      return await transaction(async () => {
        const matches = await rows(filter, true);
        // The current adapter scans from the end for deleteOne. Keep this
        // legacy behavior for test comparison, not a new public API promise.
        const selected = many ? matches : matches.slice(-1);
        for (const item of selected) {
          const result = await client.query(
            `DELETE FROM ${table} WHERE collection_name=$1 AND tenant_id=$2
            AND account_id=$3 AND id_key=$4::jsonb AND revision=$5::bigint`,
            [...scoped, item.id_key, item.revision]
          );
          if (result.rowCount !== 1) {
            throw Error('Unexpected fixture revision conflict');
          }
        }
        return { acknowledged: true, deletedCount: selected.length };
      });
    }
    const api = {
      find(filter = {}, opts = {}) {
        validateFilter(filter);
        return new FixtureCursor(async () => (await rows(filter)).map(row => row.doc), opts);
      },
      async findOne(filter = {}, opts = {}) {
        return (await this.find(filter, opts).limit(1).toArray())[0] || null;
      },
      async countDocuments(filter = {}) {
        return (await rows(filter)).length;
      },
      insertOne(doc) {
        return transaction(() => insert(doc));
      },
      insertMany(docs) {
        if (!Array.isArray(docs) || docs.length > 50) {
          throw unsupported('insertMany bound');
        }
        return transaction(async () => {
          // Validate the entire batch and its capacity before any SQL write.
          docs.forEach(prepareInsert);
          await checkCapacity(docs.length);
          const insertedIds = {};
          for (const [i, doc] of docs.entries()) {
            insertedIds[i] = (await insertPrepared(doc)).insertedId;
          }
          return { acknowledged: true, insertedCount: docs.length, insertedIds };
        });
      },
      insertIfAbsent,
      updateOne(f, c, o = {}) {
        return mutate(f, c, o, false);
      },
      updateMany(f, c, o = {}) {
        return mutate(f, c, o, true);
      },
      findOneAndUpdate(f, c, o = {}) {
        return mutate(f, c, o, false, true);
      },
      deleteOne(f = {}) {
        return remove(f, false);
      },
      deleteMany(f = {}) {
        return remove(f, true);
      },
    };
    for (const method of [
      'aggregate',
      'distinct',
      'estimatedDocumentCount',
      'replaceAll',
      'replaceOne',
      'findOneAndReplace',
      'findOneAndDelete',
      'createIndex',
      'createIndexes',
      'listIndexes',
      'indexes',
      'dropIndex',
      'bulkWrite',
      'drop',
    ]) {
      api[method] = () => {
        throw unsupported(method);
      };
    }
    return api;
  }
  return { collection, transaction };
}
module.exports = { connection, verifyServer, createFixtureRowDatabase };

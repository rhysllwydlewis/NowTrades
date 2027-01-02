'use strict';
// Small, private development database compatibility layer. PostgreSQL is the
// only database server. BSON values are preserved as extended JSON in JSONB.
const { Pool } = require('pg');
const { Query, Aggregator, update } = require('mingo');
// Resolve this package-export subpath with Node, not the legacy file resolver.
const { createRequire } = require('node:module');
createRequire(__filename)('mingo/init/system');
const { BSON, ObjectId } = require('mongodb');
const fs = require('node:fs');
const nodePath = require('node:path');
const {
  isDeepStrictEqual,
  types: { isProxy },
} = require('node:util');
const { AsyncLocalStorage } = require('node:async_hooks');
const { reportSpec, projectReportRows } = require('../../utils/adminReportFields');

const { url, localAcceptance, localPreview } = require('./config')();
function createPool() {
  const nextPool = new Pool({
    connectionString: url.toString(),
    max: 4,
    enableChannelBinding: !localAcceptance && !localPreview,
    connectionTimeoutMillis: 12000,
    idleTimeoutMillis: 10000,
  });
  nextPool.on('error', err =>
    console.warn('Preview PostgreSQL idle connection error:', err.code || err.name)
  );
  return nextPool;
}
let pool = createPool();
const txContext = new AsyncLocalStorage();
const encode = v => BSON.EJSON.stringify(v, { relaxed: true });
const decode = v => BSON.EJSON.parse(JSON.stringify(v), { relaxed: true });
const clone = v => BSON.EJSON.parse(encode(v), { relaxed: true });
const same = (a, b) =>
  isDeepStrictEqual(a, b) || (a instanceof ObjectId && b instanceof ObjectId && a.equals(b));
function plain(v) {
  if (v instanceof ObjectId) {
    return v.toHexString();
  }
  if (v instanceof Date || v instanceof RegExp || v === null || typeof v !== 'object') {
    return v;
  }
  if (Array.isArray(v)) {
    return v.map(plain);
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
}
function match(d, f = {}) {
  return new Query(plain(f), { scriptEnabled: false }).test(plain(d));
}
function readMatches(documents, filter) {
  const keys =
    filter && Object.getPrototypeOf(filter) === Object.prototype ? Object.keys(filter) : null;
  if (keys?.length === 0) {
    return documents;
  }
  // Only an immutable literal gets a prepared predicate. Leave accessor, BSON,
  // operator and compound filters on the original per-document interpreter.
  const id =
    keys?.length === 1 && keys[0] === '_id' && !isProxy(filter)
      ? Object.getOwnPropertyDescriptor(filter, '_id').value
      : undefined;
  if (typeof id !== 'string') {
    return documents.filter(row => match(row, filter));
  }
  const query = new Query({ _id: id }, { scriptEnabled: false });
  return documents.filter(row => {
    // Mingo still decides which values (including arrays) match. Preserve the
    // full interpreter input for historical rows with non-document roots.
    const subject =
      row && Object.getPrototypeOf(row) === Object.prototype && Object.hasOwn(row, '_id')
        ? { _id: plain(row._id) }
        : plain(row);
    return query.test(subject);
  });
}
function nested(o, k) {
  return k.split('.').reduce((v, p) => (v === null || v === undefined ? undefined : v[p]), o);
}
function setNested(o, k, v) {
  const keys = k.split('.');
  if (keys.some(x => ['__proto__', 'constructor', 'prototype'].includes(x))) {
    throw Error('Unsafe field');
  }
  let parent = o;
  for (const segment of keys.slice(0, -1)) {
    if (!parent[segment] || typeof parent[segment] !== 'object') {
      parent[segment] = {};
    }
    parent = parent[segment];
  }
  parent[keys.at(-1)] = v;
}
function initial(filter) {
  const document = {};
  for (const [k, v] of Object.entries(filter || {})) {
    if (k.startsWith('$') || v instanceof RegExp) {
      continue;
    }
    if (
      v &&
      typeof v === 'object' &&
      !(v instanceof Date) &&
      !(v instanceof ObjectId) &&
      !Array.isArray(v) &&
      Object.keys(v).some(x => x.startsWith('$'))
    ) {
      if ('$eq' in v) {
        setNested(document, k, v.$eq);
      }
      continue;
    }
    setNested(document, k, v);
  }
  return document;
}
function withId(d) {
  if (d._id === undefined) {
    d._id = new ObjectId();
  }
  return d;
}
function dup() {
  return Object.assign(new Error('Duplicate key'), { code: 11000 });
}
function validate(rows, idxs) {
  const all = [{ key: { _id: 1 }, unique: true }, ...idxs.filter(x => x.unique)];
  for (const ix of all) {
    const keys = Object.keys(ix.key),
      seen = new Set();
    for (const row of rows) {
      if (ix.partialFilterExpression && !match(row, ix.partialFilterExpression)) {
        continue;
      }
      const vals = keys.map(k => nested(row, k));
      if (ix.sparse && vals.every(x => x === undefined)) {
        continue;
      }
      const key = encode(vals.map(x => (x === undefined ? null : x)));
      if (seen.has(key)) {
        throw dup();
      }
      seen.add(key);
    }
  }
}
function unsetNested(o, k) {
  const keys = k.split('.');
  if (keys.some(x => ['__proto__', 'constructor', 'prototype'].includes(x))) {
    throw Error('Unsafe field');
  }
  let parent = o;
  for (const key of keys.slice(0, -1)) {
    if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, key)) {
      return;
    }
    parent = parent[key];
  }
  if (parent && typeof parent === 'object') {
    if (Array.isArray(parent) && /^\d+$/.test(keys.at(-1))) {
      parent[Number(keys.at(-1))] = null;
    } else {
      delete parent[keys.at(-1)];
    }
  }
}
function modifyArray(old, op, value) {
  if (old !== undefined && !Array.isArray(old)) {
    throw Error('Array update requires an array');
  }
  let arr = [...(old || [])];
  if (op === '$push' || op === '$addToSet') {
    const additions = value && Array.isArray(value.$each) ? value.$each : [value];
    if (op === '$addToSet') {
      for (const x of additions) {
        if (!arr.some(y => same(x, y))) {
          arr.push(x);
        }
      }
    } else {
      const position = Number.isInteger(value?.$position) ? value.$position : arr.length;
      arr.splice(position, 0, ...additions);
      if (value?.$sort !== undefined) {
        arr.sort(
          typeof value.$sort === 'number'
            ? (a, b) => (a === b ? 0 : a < b ? -1 : 1) * value.$sort
            : (a, b) => compare(a, b, value.$sort)
        );
      }
      if (Number.isInteger(value?.$slice)) {
        arr = value.$slice >= 0 ? arr.slice(0, value.$slice) : arr.slice(value.$slice);
      }
    }
  } else if (op === '$pull') {
    arr = arr.filter(x => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        !(value instanceof ObjectId)
      ) {
        return !match(
          Object.keys(value).some(k => k.startsWith('$')) ? { v: x } : x,
          Object.keys(value).some(k => k.startsWith('$')) ? { v: value } : value
        );
      }
      return !same(x, value);
    });
  } else if (op === '$pullAll') {
    arr = arr.filter(x => !value.some(y => same(x, y)));
  } else if (op === '$pop') {
    if (value === -1) {
      arr.shift();
    } else {
      arr.pop();
    }
  }
  return arr;
}
function applyNumericUpdate(document, path, op, value) {
  const previous = nested(document, path);
  if (typeof value !== 'number' || (previous !== undefined && typeof previous !== 'number')) {
    throw Error('Numeric update requires numbers');
  }
  setNested(document, path, op === '$inc' ? (previous ?? 0) + value : (previous ?? 0) * value);
}

function applyBound(document, path, op, value) {
  const previous = nested(document, path);
  if (previous === undefined || (op === '$min' ? value < previous : value > previous)) {
    setNested(document, path, value);
  }
}

function renameField(document, path, destination) {
  const previous = nested(document, path);
  if (previous !== undefined) {
    setNested(document, destination, previous);
    unsetNested(document, path);
  }
}

function applyFieldModifier(document, path, op, value) {
  switch (op) {
    case '$set':
      return setNested(document, path, value);
    case '$unset':
      return unsetNested(document, path);
    case '$inc':
    case '$mul':
      return applyNumericUpdate(document, path, op, value);
    case '$min':
    case '$max':
      return applyBound(document, path, op, value);
    case '$currentDate':
      return setNested(document, path, new Date());
    case '$rename':
      return renameField(document, path, value);
    case '$push':
    case '$addToSet':
    case '$pull':
    case '$pullAll':
    case '$pop':
      return setNested(document, path, modifyArray(nested(document, path), op, value));
    default:
      throw Error(`Unsupported update operator: ${op}`);
  }
}

function applyModifierFields(document, op, fields, arrayFilters) {
  for (const [path, value] of Object.entries(fields || {})) {
    if (path === '_id' || path.startsWith('_id.')) {
      throw Error('Immutable _id');
    }
    if (!path.split('.').some(segment => segment.startsWith('$'))) {
      applyFieldModifier(document, path, op, value);
      continue;
    }

    // Positional updates are delegated to the query interpreter, unlike
    // direct field modifiers. Never silently accept an unsupported result.
    const changed = update(document, { [op]: { [path]: value } }, arrayFilters || []);
    if (!Array.isArray(changed)) {
      throw Error('Unsupported positional update');
    }
  }
}

function modify(document, change, insert = false, opts = {}) {
  if (Array.isArray(change)) {
    const next = new Aggregator(plain(change), { scriptEnabled: false }).run([document])[0];
    if (!next) {
      throw Error('Unsupported pipeline update');
    }
    return withId(next);
  }

  if (!Object.keys(change).some(key => key.startsWith('$'))) {
    return { ...change, _id: document._id };
  }

  const { $setOnInsert: onInsert, ...ops } = change;
  if (insert && onInsert) {
    ops.$set = { ...onInsert, ...(ops.$set || {}) };
  }

  for (const [op, fields] of Object.entries(ops)) {
    applyModifierFields(document, op, fields, opts.arrayFilters);
  }
  return document;
}
async function transaction(fn) {
  const active = txContext.getStore();
  if (active) {
    return fn(active);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await txContext.run(client, () => fn(client));
    const completed = await client.query('COMMIT');
    // PostgreSQL answers COMMIT with ROLLBACK when a previous statement
    // failed, even if an optional helper caught that error. Never acknowledge
    // the callback's result unless this connection actually committed it.
    if (completed.command !== 'COMMIT') {
      throw Object.assign(new Error('The database transaction was rolled back.'), {
        code: 'TRANSACTION_ROLLED_BACK',
      });
    }
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => null);
    throw e;
  } finally {
    client.release();
  }
}
// Single-field TTL indexes apply only to BSON dates (or an array containing
// one). Never infer expiry from user text, numeric timestamps or missing fields.
function retain(documents, indexes, now = Date.now()) {
  const ttl = indexes.filter(
    ix =>
      Number.isInteger(ix.expireAfterSeconds) &&
      ix.expireAfterSeconds >= 0 &&
      Object.keys(ix.key).length === 1
  );
  if (!ttl.length) {
    return documents;
  }
  return documents.filter(
    row =>
      !ttl.some(ix => {
        if (ix.partialFilterExpression && !match(row, ix.partialFilterExpression)) {
          return false;
        }
        const value = nested(row, Object.keys(ix.key)[0]);
        return (Array.isArray(value) ? value : [value]).some(
          date => date instanceof Date && date.getTime() + ix.expireAfterSeconds * 1000 <= now
        );
      })
  );
}

// Remove expired records at rest even for idle collections. Lock and re-read
// each collection individually so a concurrent writer cannot lose its changes.
async function sweepExpired() {
  const result = await pool.query(
    "SELECT name FROM nowtrades_collections WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(indexes) ix WHERE ix ? 'expireAfterSeconds')"
  );
  for (const { name } of result.rows) {
    await transaction(async client => {
      const { rows } = await client.query(
        'SELECT documents,indexes FROM nowtrades_collections WHERE name=$1 FOR UPDATE SKIP LOCKED',
        [name]
      );
      if (!rows.length) {
        return;
      }
      const docs = decode(rows[0].documents);
      const kept = retain(docs, decode(rows[0].indexes));
      if (docs.length !== kept.length) {
        await client.query(
          'UPDATE nowtrades_collections SET documents=$2::jsonb,updated_at=now() WHERE name=$1',
          [name, encode(kept)]
        );
      }
    });
  }
}
let connected = false;
let promise = null;
let closing = null;
let sweepTimer = null;
let sweeping = null;
function scheduleSweep() {
  sweepTimer = setTimeout(async () => {
    try {
      sweeping = sweepExpired();
      await sweeping;
    } catch (error) {
      console.warn('PostgreSQL expiry sweep failed:', error.code || error.name);
    } finally {
      sweeping = null;
      if (connected && !closing) {
        scheduleSweep();
      }
    }
  }, 60000);
  sweepTimer.unref();
}
async function load(name, client = txContext.getStore() || pool) {
  const result = await client.query(
    'SELECT documents,indexes FROM nowtrades_collections WHERE name=$1',
    [name]
  );
  if (!result.rows.length) {
    return { documents: [], indexes: [] };
  }
  const indexes = decode(result.rows[0].indexes);
  return { documents: retain(decode(result.rows[0].documents), indexes), indexes };
}
// Read reporting fields at the database boundary, rather than transferring
// every account/profile/service document to the compatibility interpreter.
// This retains JSON/BSON dates, missing keys and row order. Collections with
// expiry policies use the existing TTL-aware path instead.
async function readAdminReportFields(report) {
  const { collection, fields, nested: nestedFields = {} } = reportSpec(report);
  const result = await (txContext.getStore() || pool).query(
    `SELECT indexes, (
      SELECT COALESCE(jsonb_agg(
        CASE WHEN jsonb_typeof(doc.value) = 'object' THEN
          COALESCE((SELECT jsonb_object_agg(field.key, doc.value -> field.key)
            FROM unnest($2::text[]) field(key) WHERE doc.value ? field.key), '{}'::jsonb)
          || COALESCE((SELECT jsonb_object_agg(child.key,
            CASE WHEN jsonb_typeof(doc.value -> child.key) = 'object' THEN
              COALESCE((SELECT jsonb_object_agg(field.key, (doc.value -> child.key) -> field.key)
                FROM jsonb_array_elements_text(child.value) field(key)
                WHERE (doc.value -> child.key) ? field.key), '{}'::jsonb)
            ELSE 'null'::jsonb END)
            FROM jsonb_each($3::jsonb) child WHERE doc.value ? child.key), '{}'::jsonb)
        ELSE 'null'::jsonb END ORDER BY doc.ordinality), '[]'::jsonb)
      FROM jsonb_array_elements(documents) WITH ORDINALITY doc(value, ordinality)
    ) AS projected FROM nowtrades_collections WHERE name=$1`,
    [collection, fields, JSON.stringify(nestedFields)]
  );
  if (!result.rows.length) {
    return [];
  }
  const { indexes, projected } = result.rows[0];
  if (decode(indexes).some(index => Number.isInteger(index.expireAfterSeconds) && index.expireAfterSeconds >= 0)) {
    return projectReportRows(report, (await load(collection)).documents);
  }
  return decode(projected);
}

function mutate(name, fn) {
  return transaction(async client => {
    await client.query(
      'INSERT INTO nowtrades_collections(name) VALUES($1) ON CONFLICT DO NOTHING',
      [name]
    );
    const locked = await client.query(
      'SELECT documents,indexes FROM nowtrades_collections WHERE name=$1 FOR UPDATE',
      [name]
    );
    const indexes = decode(locked.rows[0].indexes),
      docs = retain(decode(locked.rows[0].documents), indexes);
    const result = await fn(docs, indexes);
    validate(docs, indexes);
    // Compare against the locked persisted JSONB row, not the TTL-filtered input.
    // This skips redundant physical rewrites without skipping validation or
    // the physical removal of expired documents during an otherwise unchanged call.
    await client.query(
      'UPDATE nowtrades_collections SET documents=$2::jsonb,indexes=$3::jsonb,updated_at=now() WHERE name=$1 AND (documents IS DISTINCT FROM $2::jsonb OR indexes IS DISTINCT FROM $3::jsonb)',
      [name, encode(docs), encode(indexes)]
    );
    return result;
  });
}
function compare(a, b, sort) {
  for (const [k, d] of Object.entries(sort || {})) {
    const x = nested(a, k),
      y = nested(b, k);
    if (same(x, y)) {
      continue;
    }
    if (x === null || x === undefined) {
      return -d;
    }
    if (y === null || y === undefined) {
      return d;
    }
    return (x < y ? -1 : 1) * d;
  }
  return 0;
}
function project(doc, spec) {
  if (!doc || !spec || !Object.keys(spec).length) {
    return doc;
  }
  // Query projection preserves ObjectId and Date values from the stored document.
  return new Query({}).find([doc], spec).all()[0] || null;
}
class Cursor {
  constructor(run, opts = {}) {
    this.run = run;
    this.s = opts.sort || null;
    this.n = opts.skip || 0;
    this.l = opts.limit || 0;
    this.p = opts.projection || null;
    this.pos = 0;
    this.cached = null;
  }
  sort(s) {
    this.s = s;
    return this;
  }
  skip(n) {
    this.n = n;
    return this;
  }
  limit(n) {
    this.l = n;
    return this;
  }
  project(p) {
    this.p = p;
    return this;
  }
  batchSize() {
    return this;
  }
  hint() {
    return this;
  }
  maxTimeMS() {
    return this;
  }
  collation() {
    return this;
  }
  allowDiskUse() {
    return this;
  }
  async toArray() {
    let documents = await this.run();
    if (this.s) {
      documents.sort((x, y) => compare(x, y, this.s));
    }
    if (this.n) {
      documents = documents.slice(this.n);
    }
    if (this.l) {
      documents = documents.slice(0, Math.abs(this.l));
    }
    if (this.p) {
      documents = documents.map(x => project(x, this.p));
    }
    return documents;
  }
  async next() {
    this.cached ||= await this.toArray();
    return this.cached[this.pos++] || null;
  }
  async hasNext() {
    this.cached ||= await this.toArray();
    return this.pos < this.cached.length;
  }
  async forEach(f) {
    for (const d of await this.toArray()) {
      await f(d);
    }
  }
  close() {
    this.cached = [];
    return Promise.resolve();
  }
  async *[Symbol.asyncIterator]() {
    for (const d of await this.toArray()) {
      yield d;
    }
  }
}
class Collection {
  constructor(name) {
    if (typeof name !== 'string' || !name || name.length > 128) {
      throw Error('Invalid collection name');
    }
    this.collectionName = name;
  }
  find(filter = {}, opts = {}) {
    return new Cursor(async () => {
      const { documents } = await load(this.collectionName);
      return readMatches(documents, filter);
    }, opts);
  }
  async findOne(filter = {}, opts = {}) {
    return (await this.find(filter, opts).limit(1).toArray())[0] || null;
  }
  async countDocuments(filter = {}) {
    return (await this.find(filter).toArray()).length;
  }
  estimatedDocumentCount() {
    return this.countDocuments();
  }
  async distinct(k, filter = {}) {
    const out = [];
    for (const document of await this.find(filter).toArray()) {
      const fieldValue = nested(document, k);
      for (const i of Array.isArray(fieldValue) ? fieldValue : [fieldValue]) {
        if (i !== undefined && !out.some(a => same(a, i))) {
          out.push(i);
        }
      }
    }
    return out;
  }
  aggregate(pipeline = [], opts = {}) {
    return new Cursor(async () => {
      const { documents } = await load(this.collectionName);
      const references = new Set();
      function scan(p) {
        for (const stage of p || []) {
          if (stage.$lookup?.from) {
            references.add(stage.$lookup.from);
          }
          if (stage.$unionWith) {
            references.add(
              typeof stage.$unionWith === 'string' ? stage.$unionWith : stage.$unionWith.coll
            );
          }
          if (stage.$graphLookup?.from) {
            references.add(stage.$graphLookup.from);
          }
          if (stage.$lookup?.pipeline) {
            scan(stage.$lookup.pipeline);
          }
          if (stage.$facet) {
            for (const x of Object.values(stage.$facet)) {
              scan(x);
            }
          }
        }
      }
      scan(pipeline);
      const collections = new Map();
      for (const n of references) {
        collections.set(n, (await load(n)).documents.map(plain));
      }
      // Queries and projections in pipelines operate on normalized document IDs.
      return new Aggregator(plain(pipeline), {
        scriptEnabled: false,
        collectionResolver: n => collections.get(n) || [],
      }).run(documents.map(plain));
    }, opts);
  }
  replaceAll(docs) {
    return mutate(this.collectionName, rows => {
      rows.splice(0, rows.length, ...docs.map(d => clone(withId(d))));
      return true;
    });
  }
  insertOne(doc) {
    return mutate(this.collectionName, rows => {
      withId(doc);
      rows.push(clone(doc));
      return { acknowledged: true, insertedId: doc._id };
    });
  }
  insertIfAbsent(filter, document) {
    return mutate(this.collectionName, rows => {
      const existing = rows.find(row => match(row, filter));
      if (existing) {
        return { inserted: false, document: existing };
      }
      const saved = clone(withId(document));
      rows.push(saved);
      return { inserted: true, document: saved };
    });
  }
  insertMany(docs) {
    return mutate(this.collectionName, rows => {
      const insertedIds = {};
      docs.forEach((d, i) => {
        withId(d);
        insertedIds[i] = d._id;
        rows.push(clone(d));
      });
      return { acknowledged: true, insertedCount: docs.length, insertedIds };
    });
  }
  _update(filter, change, opts = {}, many = false, returnDoc = false) {
    return mutate(this.collectionName, rows => {
      let indices = rows.map((d, i) => (match(d, filter) ? i : -1)).filter(i => i >= 0);
      if (opts.sort) {
        indices.sort((a, b) => compare(rows[a], rows[b], opts.sort));
      }
      if (!many) {
        indices = indices.slice(0, 1);
      }
      let modifiedCount = 0,
        upsertedId = null,
        before = null,
        after = null;
      for (const i of indices) {
        const old = clone(rows[i]);
        const next = modify(rows[i], change, false, opts);
        if (!same(old, next)) {
          modifiedCount++;
        }
        rows[i] = next;
        if (before === null) {
          before = old;
          after = clone(next);
        }
      }
      if (!indices.length && opts.upsert) {
        const upsertBase = withId(initial(filter));
        const next = modify(upsertBase, change, true, opts);
        rows.push(next);
        upsertedId = next._id;
        after = clone(next);
      }
      if (returnDoc) {
        const value = project(
          opts.returnDocument === 'after' || opts.returnOriginal === false ? after : before,
          opts.projection
        );
        return opts.includeResultMetadata
          ? {
              value,
              ok: 1,
              lastErrorObject: { updatedExisting: indices.length > 0, upserted: upsertedId },
            }
          : value;
      }
      return {
        acknowledged: true,
        matchedCount: indices.length,
        modifiedCount,
        upsertedId,
        upsertedCount: upsertedId ? 1 : 0,
      };
    });
  }
  updateOne(f, c, o) {
    return this._update(f, c, o);
  }
  updateMany(f, c, o) {
    return this._update(f, c, o, true);
  }
  replaceOne(f, c, o) {
    return this._update(f, c, o);
  }
  findOneAndUpdate(f, c, o) {
    return this._update(f, c, o, false, true);
  }
  findOneAndReplace(f, c, o) {
    return this._update(f, c, o, false, true);
  }
  _delete(f, many) {
    return mutate(this.collectionName, rows => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (match(rows[i], f) && (many || !count)) {
          rows.splice(i, 1);
          count++;
        }
      }
      return { acknowledged: true, deletedCount: count };
    });
  }
  deleteOne(f = {}) {
    return this._delete(f, false);
  }
  deleteMany(f = {}) {
    return this._delete(f, true);
  }
  findOneAndDelete(f, o = {}) {
    return mutate(this.collectionName, rows => {
      const i = rows.findIndex(d => match(d, f));
      const value = i < 0 ? null : project(rows.splice(i, 1)[0], o.projection);
      return o.includeResultMetadata ? { value, ok: 1 } : value;
    });
  }
  createIndex(key, opts = {}) {
    // Nonunique indexes are metadata only in this deliberately tiny preview.
    return mutate(this.collectionName, (_docs, ix) => {
      const name =
        opts.name ||
        Object.entries(key)
          .map(([k, v]) => `${k}_${v}`)
          .join('_');
      const item = { key, ...opts, name };
      const i = ix.findIndex(x => x.name === name);
      if (i < 0) {
        ix.push(item);
      } else if (!same(ix[i], item)) {
        throw Object.assign(Error('Index options conflict'), { code: 85 });
      }
      return name;
    });
  }
  async createIndexes(idx) {
    const names = [];
    for (const x of idx) {
      const { key, ...opts } = x;
      names.push(await this.createIndex(key, opts));
    }
    return names;
  }
  listIndexes() {
    return new Cursor(async () => [
      { name: '_id_', key: { _id: 1 }, unique: true },
      ...(await load(this.collectionName)).indexes,
    ]);
  }
  indexes() {
    return this.listIndexes().toArray();
  }
  dropIndex(n) {
    return mutate(this.collectionName, (_d, idx) => {
      const i = idx.findIndex(x => x.name === n);
      if (i < 0) {
        throw Object.assign(Error('Index not found'), { code: 27 });
      }
      idx.splice(i, 1);
      return { ok: 1 };
    });
  }
  bulkWrite(ops) {
    return transaction(async () => {
      const summary = {
        acknowledged: true,
        insertedCount: 0,
        matchedCount: 0,
        modifiedCount: 0,
        deletedCount: 0,
        upsertedCount: 0,
        insertedIds: {},
        upsertedIds: {},
      };
      for (let i = 0; i < ops.length; i++) {
        const [kind, op] = Object.entries(ops[i])[0];
        let result = null;
        if (kind === 'insertOne') {
          result = await this.insertOne(op.document);
          summary.insertedCount++;
          summary.insertedIds[i] = result.insertedId;
        } else if (['updateOne', 'updateMany', 'replaceOne'].includes(kind)) {
          result = await this[kind](op.filter, op.update || op.replacement, op);
          summary.matchedCount += result.matchedCount;
          summary.modifiedCount += result.modifiedCount;
          summary.upsertedCount += result.upsertedCount;
          if (result.upsertedId) {
            summary.upsertedIds[i] = result.upsertedId;
          }
        } else if (['deleteOne', 'deleteMany'].includes(kind)) {
          result = await this[kind](op.filter);
          summary.deletedCount += result.deletedCount;
        } else {
          throw Error(`Unsupported bulk operation: ${kind}`);
        }
      }
      return summary;
    });
  }
  async drop() {
    await (txContext.getStore() || pool).query('DELETE FROM nowtrades_collections WHERE name=$1', [
      this.collectionName,
    ]);
    return true;
  }
}
const collections = new Map();
const db = {
  supportsTransactions: true,
  readAdminReportFields,
  databaseName: url.pathname.slice(1),
  collection(name) {
    if (!collections.has(name)) {
      collections.set(name, new Collection(name));
    }
    return collections.get(name);
  },
  admin() {
    return {
      ping: async () => {
        await (txContext.getStore() || pool).query('SELECT 1');
        return { ok: 1 };
      },
      command: () =>
        Promise.reject(Error('Unsupported administrative command in PostgreSQL preview')),
    };
  },
  async command(c) {
    if (c.ping) {
      return this.admin().ping();
    }
    if (c.collStats) {
      const { documents } = await load(c.collStats);
      return { ok: 1, count: documents.length, size: Buffer.byteLength(encode(documents)) };
    }
    throw Error('Unsupported database command in PostgreSQL preview');
  },
  listCollections(filter = {}) {
    return new Cursor(async () => {
      const result = await (txContext.getStore() || pool).query(
        'SELECT name FROM nowtrades_collections ORDER BY name'
      );
      return result.rows.filter(d => match(d, filter)).map(d => ({ ...d, type: 'collection' }));
    });
  },
  async createCollection(name) {
    await (txContext.getStore() || pool).query(
      'INSERT INTO nowtrades_collections(name) VALUES($1) ON CONFLICT DO NOTHING',
      [name]
    );
    return this.collection(name);
  },
  dropCollection(name) {
    return Promise.resolve().then(() => this.collection(name).drop());
  },
  client: {
    startSession() {
      return {
        withTransaction: (fn, { lockCollections = [] } = {}) =>
          transaction(async client => {
            // Each collection is one JSONB row. Lock the aggregate before its
            // first read, without rewriting its documents for a no-op mutation.
            // Acquire in a stable order across related community routes.
            for (const writeCollection of [...new Set(lockCollections)].sort()) {
              await client.query(
                'INSERT INTO nowtrades_collections(name) VALUES($1) ON CONFLICT DO NOTHING',
                [writeCollection]
              );
              await client.query(
                'SELECT name FROM nowtrades_collections WHERE name=$1 FOR UPDATE',
                [writeCollection]
              );
            }
            return fn();
          }),
        endSession: () => Promise.resolve(),
      };
    },
  },
};
async function connect() {
  if (closing) {
    await closing;
  }
  if (connected) {
    return db;
  }
  if (!promise) {
    promise = (async () => {
      await pool.query(fs.readFileSync(nodePath.join(__dirname, 'schema.sql'), 'utf8'));
      await db.admin().ping();
      connected = true;
      scheduleSweep();
      return db;
    })().catch(e => {
      promise = null;
      throw e;
    });
  }
  return promise;
}
function close() {
  if (!closing) {
    closing = (async () => {
      await promise?.catch(() => null);
      connected = false;
      clearTimeout(sweepTimer);
      await sweeping?.catch(() => null);
      await pool.end();
      // The pg pool cannot be reopened once ended.
      pool = createPool();
      promise = null;
    })().finally(() => {
      closing = null;
    });
  }
  return closing;
}
module.exports = {
  sweepExpired,
  connect,
  getDb: connect,
  getCollection: async n => (await connect()).collection(n),
  close,
  isConnected: () => connected,
  getConnectionState: () => (connected ? 'connected' : 'disconnected'),
  getConnectionError: () => null,
  isMongoAvailable: () => true,
  // Never return the actual DSN or credentials. A preview process may only
  // reuse a pool bound to its exact isolated configuration, not a cached pool
  // created for another environment or even another disposable instance.
  isLocalPreviewConnection: () => localPreview,
  matchesLocalPreviewConnection: configured =>
    localPreview && configured.localPreview && configured.url.href === url.href,
  getConnectionDetails: () => ({
    host: url.hostname,
    dbName: db.databaseName,
    engine: 'postgresql',
  }),
  getClient: () => db.client,
};

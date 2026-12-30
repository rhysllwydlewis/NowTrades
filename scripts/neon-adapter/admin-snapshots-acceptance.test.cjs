'use strict';

// Run explicitly against an EMPTY disposable database. No default connection or production fallback.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

test('snapshot restore commits all selected data or rolls back every write', async t => {
  assert.equal(process.env.NOWTRADES_SNAPSHOT_REHEARSAL, 'synthetic');
  const cfg = require('./config')();
  assert.ok(cfg.localAcceptance);
  assert.equal(cfg.url.username, 'nt_snapshot');
  assert.ok(Number(cfg.url.port) > 1023 && Number(cfg.url.port) !== 5432);
  assert.equal(
    Object.keys(process.env).some(k => /^PG[A-Z_]/u.test(k) && process.env[k]),
    false
  );
  const { Client } = require('pg');
  const { ObjectId } = require('mongodb');
  const sql = new Client({ connectionString: cfg.url.toString() });
  await sql.connect();
  t.after(() => sql.end());
  const initial = await sql.query("SELECT to_regclass('public.nowtrades_collections') AS existing");
  assert.equal(initial.rows[0].existing, null, 'Refusing a non-empty application database');
  const db = require('../../db-unified');
  const backend = require('../../db');
  t.after(() => backend.close());
  const snapshots = require('../../services/adminSnapshots.service');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-pg-snapshot-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = new ObjectId('000000000000000000000001');
  const date = new Date('2020-01-02T00:00:00.000Z');
  await db.write('notes', [{ _id: id, when: date, title: 'snapshot note' }]);
  await db.write('settings', { site: 'snapshot settings' });
  await db.write('savedItems', [{ id: 'snapshot-tail' }]);
  await db.write('content', { outsideScope: true });
  // Exercise the real admin routes and session middleware; only redirect snapshot files
  // into this test's private temporary directory. Never open the application's backup directory.
  const createLocal = snapshots.create;
  const listLocal = snapshots.list;
  const restoreLocal = snapshots.restore;
  t.mock.method(snapshots, 'create', options => createLocal({ ...options, dir }));
  t.mock.method(snapshots, 'list', () => listLocal(dir));
  t.mock.method(snapshots, 'restore', options => restoreLocal({ ...options, dir }));
  process.env.OWNER_EMAIL = 'snapshot-owner@example.invalid';
  const owner = {
    id: 'snapshot-owner',
    email: process.env.OWNER_EMAIL,
    role: 'admin',
    isOwner: true,
    verified: true,
  };
  await db.write('users', [owner]);
  const express = require('express');
  const request = require('supertest');
  const jwt = require('jsonwebtoken');
  const app = express()
    .use(express.json())
    .use(require('cookie-parser')())
    .use('/api/admin', require('../../routes/admin'));
  const now = Date.now();
  const token = jwt.sign(
    { id: owner.id, role: owner.role, auth_time_ms: now, auth_time: Math.floor(now / 1000) },
    require('../../middleware/auth').JWT_SECRET,
    { expiresIn: '5m' }
  );
  const call = (method, route, body) =>
    request(app)[method](`/api/admin/backup/${route}`).set('Cookie', `token=${token}`).send(body);
  assert.equal((await request(app).get('/api/admin/backup/list')).status, 401);
  const saved = await call('post', 'create');
  assert.equal(saved.status, 200);
  const { filename } = saved.body;
  const listing = await call('get', 'list');
  assert.equal(listing.body.backups[0].filename, filename);
  assert.equal(listing.body.backups[0].restorable, true);
  assert.equal((await call('post', 'restore', { filename })).status, 400);
  await db.write('notes', [{ id: 'live-note' }]);
  await db.write('settings', { site: 'current settings' });
  await db.write('savedItems', [{ id: 'live-tail' }]);
  const currentRows = async () =>
    (
      await sql.query(
        'SELECT name,documents,indexes,updated_at FROM nowtrades_collections ORDER BY name'
      )
    ).rows;
  const before = await currentRows();
  let audits = 0;
  const restore = () =>
    snapshots.restore({
      dir,
      filename,
      confirmedFilename: filename,
      audit: async () => {
        audits++;
        return db.insertOne('audit_logs', { id: 'restore-audit' });
      },
    });
  // Reject the LAST collection only. PostgreSQL must revert preceding genuine UPDATEs.
  await sql.query(`ALTER TABLE nowtrades_collections ADD CONSTRAINT synthetic_reject_tail
    CHECK (name <> 'savedItems' OR NOT (documents @> '[{"id":"snapshot-tail"}]'::jsonb))`);
  await assert.rejects(restore, /synthetic_reject_tail/);
  assert.deepEqual(await currentRows(), before);
  assert.equal(audits, 0);
  await sql.query('ALTER TABLE nowtrades_collections DROP CONSTRAINT synthetic_reject_tail');
  await assert.rejects(
    () =>
      snapshots.restore({ dir, filename, confirmedFilename: filename, audit: async () => null }),
    /audit/
  );
  assert.deepEqual(await currentRows(), before);
  const file = path.join(dir, filename);
  const original = await fs.readFile(file, 'utf8');
  const envelope = JSON.parse(original);
  envelope.sha256 = 'corrupt';
  await fs.writeFile(file, JSON.stringify(envelope));
  await assert.rejects(restore, /incomplete or unreadable/);
  const damaged = JSON.parse(envelope.payload);
  delete damaged.data.settings;
  envelope.payload = JSON.stringify(damaged);
  envelope.sha256 = createHash('sha256').update(envelope.payload).digest('hex');
  await fs.writeFile(file, JSON.stringify(envelope));
  await assert.rejects(restore, /incomplete or unreadable/);
  assert.deepEqual(await currentRows(), before);
  await fs.writeFile(file, original);
  const restored = await call('post', 'restore', { filename, confirmedFilename: filename });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.collectionsRestored, snapshots.COLLECTIONS.length);
  const [note] = await db.read('notes', { throwOnError: true });
  assert.ok(note._id instanceof ObjectId && note._id.equals(id));
  assert.ok(note.when instanceof Date && note.when.getTime() === date.getTime());
  assert.deepEqual(await db.read('settings'), { site: 'snapshot settings' });
  assert.equal((await db.read('savedItems'))[0].id, 'snapshot-tail');
  assert.equal((await db.read('audit_logs'))[0].action, 'BACKUP_RESTORED');
  assert.deepEqual(await db.read('content'), { outsideScope: true });
});

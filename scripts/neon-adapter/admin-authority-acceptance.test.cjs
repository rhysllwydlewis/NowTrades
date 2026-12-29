'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const { Client } = require('pg');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const configuration = require('./config');

const config = configuration();
if (!config.localAcceptance || config.url.hostname !== '127.0.0.1') {
  throw new Error('Requires the disposable loopback PostgreSQL acceptance service');
}

// All fixture data, grants, audit logs and the failure trigger are in this
// unique schema, never the default schema or the browser tests' fixtures.
const schema = `admin_authority_${randomBytes(8).toString('hex')}`;
const client = new Client({ connectionString: config.url.toString() });
const actorId = 'fixture-owner';
process.env.OWNER_EMAIL = 'fixture-owner@example.invalid';
process.env.EMAIL_ENABLED = 'false';

const account = (id, role = 'customer', extra = {}) => ({
  id,
  role,
  email: `${id}@example.invalid`,
  verified: true,
  ...extra,
});
const cases = [
  ['post', '/api/admin/users/ordinary/grant-admin', {}],
  ['post', '/api/admin/users/staff/revoke-admin', { newRole: 'customer' }],
  [
    'post',
    '/api/admin/users',
    {
      name: 'Local administrator',
      email: 'new-admin@example.invalid',
      password: 'Disposable12345!',
      role: 'admin',
    },
  ],
  ['post', '/api/admin/users/staff/revoke-admin', { newRole: 'supplier' }],
  ['put', '/api/v2/admin/users/staff', { role: 'supplier' }],
  [
    'post',
    '/api/admin/users',
    {
      name: 'Supplier fixture',
      email: 'new-supplier@example.invalid',
      password: 'Disposable12345!',
      role: 'supplier',
    },
  ],
  ['put', '/api/v2/admin/users/ordinary', { role: 'support' }],
  ['post', '/api/v2/admin/users/ordinary/permissions', { permission: 'admin:users:read' }],
  ['delete', '/api/v2/admin/users/with-grant/permissions/admin:users:read', {}],
  ['put', '/api/admin/users/local', { email: 'corrected@example.invalid' }],
  ['put', '/api/v2/admin/users/local', { email: 'corrected@example.invalid' }],
  ['post', '/api/admin/users/pending/verify', {}],
  ['post', '/api/admin/users/bulk-verify', { userIds: ['pending', 'pending-two'] }],
  ['post', '/api/admin/users/ordinary/suspend', { suspended: true }],
  ['post', '/api/admin/users/ordinary/ban', { banned: true }],
  ['post', '/api/v2/admin/users/ordinary/ban', {}],
  ['post', '/api/v2/admin/users/banned/unban', {}],
  [
    'post',
    '/api/admin/users/bulk-suspend',
    { userIds: ['expired', 'ordinary'], duration: '1 hour' },
  ],
];

let app = null;
let db = null;
let secret = null;
const disconnects = [];
let schemaCreated = false;

test.before(async () => {
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  schemaCreated = true;
  await client.query(`SET search_path TO ${schema}`);
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  // Load the adapter only after setting its session schema. Verify the SQL
  // server and the application are reading/writing the same fixture table.
  db = require('../../db-unified');
  require('../../utils/accountRestriction').dropLiveSessions = id => disconnects.push(id);
  secret = require('../../middleware/auth').JWT_SECRET;
  app = express()
    .use(express.json())
    .use(cookieParser())
    .use('/api/admin', require('../../routes/admin-user-management'))
    .use('/api/admin', require('../../routes/admin'))
    .use('/api/v2/admin', require('../../routes/admin-v2'));
  for (const row of [
    account(actorId, 'admin', { isOwner: true }),
    account('ordinary'),
    account('staff', 'admin'),
    account('pending', 'customer', { verified: false }),
    account('pending-two', 'customer', { verified: false }),
    account('with-grant', 'customer', { customPermissions: ['admin:users:read'] }),
    account('local', 'customer', {
      signupMethod: 'admin_created',
      authProvider: 'admin',
      passwordHash: 'fixture-local',
    }),
    account('linked', 'customer', {
      signupMethod: 'email_password',
      authProvider: 'mixed',
      authProviderIds: { google: 'fixture-provider' },
    }),
    account('banned', 'customer', { banned: true }),
    account('expired', 'customer', {
      suspended: true,
      suspensionExpiresAt: '2001-01-01T00:00:00Z',
    }),
  ]) {
    assert.ok(await db.insertOne('users', row, { throwOnError: true }));
  }
  assert.equal(
    (
      await client.query(
        "SELECT jsonb_array_length(documents) AS n FROM nowtrades_collections WHERE name='users'"
      )
    ).rows[0].n,
    10
  );
});

test.after(async () => {
  try {
    if (db) {
      await require('../../db').close();
    }
    if (schemaCreated) {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});

function call(method, route, body) {
  const now = Date.now();
  const token = jwt.sign(
    { id: actorId, role: 'admin', auth_time_ms: now, auth_time: Math.floor(now / 1000) },
    secret,
    { expiresIn: '5m' }
  );
  return request(app)[method](route).set('Cookie', `token=${token}`).send(body);
}

test('a rejected durable audit write rolls back all privileged changes before live-session effects', async () => {
  const before = await db.read('users', { throwOnError: true });
  await client.query(`CREATE FUNCTION reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.name='audit_logs' THEN RAISE EXCEPTION 'deliberate fixture audit rejection'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_audit BEFORE INSERT OR UPDATE ON nowtrades_collections FOR EACH ROW EXECUTE FUNCTION reject_audit();`);
  try {
    for (const [method, route, body] of cases) {
      const response = await call(method, route, body);
      assert.equal(response.status, 503, `${method} ${route}: ${JSON.stringify(response.body)}`);
      assert.deepEqual(await db.read('users', { throwOnError: true }), before, route);
      assert.deepEqual(await db.read('audit_logs', { throwOnError: true }), [], route);
      assert.deepEqual(await db.read('suppliers', { throwOnError: true }), [], route);
      assert.deepEqual(disconnects, [], route);
    }
  } finally {
    await client.query('DROP TRIGGER reject_audit ON nowtrades_collections');
  }
});

test('expiry, provider safeguards, local address correction and committed changes agree with their audit records', async () => {
  const post = (route, body) => call('post', route, body);
  const put = (route, body) => call('put', route, body);
  const find = id => db.findOne('users', { id }, { throwOnError: true });
  const response = await post('/api/admin/users/bulk-suspend', {
    userIds: ['expired'],
    duration: '1 hour',
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.updated, 1);
  assert.equal(response.body.alreadyDone, 0);
  assert.equal((await find('expired')).suspended, true);
  assert.ok(Date.parse((await find('expired')).suspensionExpiresAt) > Date.now());
  assert.deepEqual(disconnects, ['expired']);
  assert.equal(
    (await put('/api/admin/users/local', { email: 'corrected@example.invalid' })).status,
    200
  );
  const local = await find('local');
  assert.equal(local.signupMethod, 'admin_created');
  assert.equal(local.verified, false);
  assert.equal(require('../../services/userProvenance.service').canResendVerification(local), true);
  for (const prefix of ['/api/admin', '/api/v2/admin']) {
    assert.equal(
      (await put(`${prefix}/users/linked`, { email: 'wrong@example.invalid' })).status,
      400
    );
  }
  assert.equal(
    (await post('/api/admin/users/staff/account-type', { targetRole: 'supplier' })).status,
    403
  );
  assert.equal(
    (await post('/api/admin/users/staff/revoke-admin', { newRole: 'customer' })).status,
    200
  );
  assert.equal((await find('staff')).role, 'customer');
  assert.equal(
    (await post('/api/v2/admin/users/ordinary/permissions', { permission: 'admin:users:read' }))
      .status,
    200
  );
  assert.deepEqual((await find('ordinary')).customPermissions, ['admin:users:read']);
  assert.equal((await post('/api/admin/users/pending/verify', {})).status, 200);
  assert.equal((await find('pending')).verificationMethod, 'manual_admin');
  const audits = await db.read('audit_logs', { throwOnError: true });
  assert.equal(audits.length, 5);
  assert.ok(
    audits.some(row => row.action === 'PERMISSION_GRANTED' && row.resource.id === 'ordinary')
  );
});

test('system health and version details require a current administrator', async () => {
  for (const route of ['/api/admin/db-status', '/api/admin/settings/system-info']) {
    assert.equal((await request(app).get(route)).status, 401);
    for (const id of ['ordinary', 'banned']) {
      // Keep the role claim stale, not the credential proof: the earlier
      // permission grant changes accessChangedAt. JWT iat alone has only
      // second precision and can precede that change in a fast CI run.
      const now = Date.now();
      const token = jwt.sign(
        { id, role: 'admin', auth_time_ms: now, auth_time: Math.floor(now / 1000) },
        secret,
        { expiresIn: '5m' }
      );
      const denied = await request(app).get(route).set('Cookie', `token=${token}`);
      assert.equal(denied.status, 403, `${id} ${route}`);
      if (id === 'ordinary') {
        assert.equal(denied.body.error, 'Forbidden');
        assert.match(denied.body.message, /Your current role is customer/);
      } else {
        assert.equal(denied.body.code, 'ACCOUNT_BANNED');
      }
    }
    const response = await call('get', route);
    assert.equal(response.status, 200);
    if (route.endsWith('/db-status')) {
      assert.equal(response.body.engine, 'postgresql');
      assert.equal(response.body.connected, true);
    } else {
      assert.equal(response.body.database, 'PostgreSQL');
      assert.equal(response.body.environment, 'test');
    }
  }
});

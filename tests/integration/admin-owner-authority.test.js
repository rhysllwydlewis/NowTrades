/** @jest-environment node */
'use strict';

// Explicit fake configured owner identity; no external account is accessed.
process.env.OWNER_EMAIL = 'owner@example.invalid';
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const mockRows = new Map();
const mockAudit = jest.fn(async () => ({ id: 'audit-fixture' }));
const mockDrop = jest.fn();
const mockDelete = jest.fn();
const mockMatch = (row, query) =>
  row &&
  Object.entries(query).every(([field, expected]) => {
    const value = field.split('.').reduce((record, key) => record?.[key], row);
    if (expected && typeof expected === 'object' && '$exists' in expected) {
      return (value !== undefined) === expected.$exists;
    }
    return value === expected;
  });

jest.mock('../../db-unified', () => ({
  withTransaction: jest.fn(work => work()),
  findWithOptions: jest.fn(async () => []),
  findOne: jest.fn(async (collection, query) =>
    collection === 'users'
      ? [...mockRows.values()].find(row => mockMatch(row, query)) || null
      : null
  ),
  read: jest.fn(async collection => (collection === 'users' ? [...mockRows.values()] : [])),
  updateOne: jest.fn(async (collection, query, update) => {
    const row =
      collection === 'users' && [...mockRows.values()].find(value => mockMatch(value, query));
    if (!row) {
      return false;
    }
    Object.assign(row, update.$set || {});
    for (const key of Object.keys(update.$unset || {})) {
      delete row[key];
    }
    return true;
  }),
  insertOne: jest.fn(async (collection, user) => {
    if (collection === 'users') {
      mockRows.set(user.id, user);
    }
    return user;
  }),
  uid: jest.fn(prefix => `${prefix}-fixture`),
}));
jest.mock('../../middleware/audit', () => ({
  ...jest.requireActual('../../middleware/audit'),
  auditLog: mockAudit,
  auditMiddleware: () => (_req, _res, next) => next(),
}));
jest.mock('../../utils/auditTrail', () => ({
  ...jest.requireActual('../../utils/auditTrail'),
  createAuditLog: mockAudit,
}));
jest.mock('../../utils/accountRestriction', () => ({
  ...jest.requireActual('../../utils/accountRestriction'),
  dropLiveSessions: mockDrop,
}));
jest.mock('../../services/adminUserDeletion.service', () => ({
  ...jest.requireActual('../../services/adminUserDeletion.service'),
  deleteUserAndOwnedData: mockDelete,
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));

const db = require('../../db-unified');
const { JWT_SECRET } = require('../../middleware/auth');
const { clearPermissionCache } = require('../../middleware/permissions');
const legacy = require('../../routes/admin-user-management');
const v2 = require('../../routes/admin-v2');

const user = (id, role, extra = {}) => ({
  id,
  email: `${id}@example.invalid`,
  role,
  verified: true,
  ...extra,
});
let app;
beforeEach(() => {
  mockRows.clear();
  [
    user('owner', 'admin', { isOwner: true }),
    user('admin', 'admin', {
      customPermissions: ['admin:users:grant-admin', 'admin:users:revoke-admin'],
    }),
    user('peer', 'admin'),
    user('support', 'support'),
    user('customer', 'customer', {
      passwordHash: 'fake-hash',
      resetToken: 'fake-old-reset',
      resetTokenExpiresAt: '2027-01-01T00:00:00Z',
    }),
    user('raw-owner', 'owner'),
  ].forEach(record => mockRows.set(record.id, record));
  jest.clearAllMocks();
  clearPermissionCache();
  app = express().use(express.json()).use(cookieParser());
  app.use('/api/admin', legacy);
  app.use('/api/v1/admin', legacy);
  app.use('/api/v2/admin', v2);
});

function token(id, time = Date.now() - 30000) {
  return jwt.sign(
    { id, role: 'admin', auth_time: Math.floor(time / 1000), auth_time_ms: time },
    JWT_SECRET,
    { expiresIn: '5m' }
  );
}
function call(method, route, actor = 'admin', credential = token(actor)) {
  return request(app)[method](route).set('Cookie', `token=${credential}`);
}
function fresh(id) {
  return token(id, Date.now());
}

describe.each(['/api/admin', '/api/v1/admin'])('legacy privilege alias %s', prefix => {
  test('ordinary admins cannot grant, revoke or create admin roles, even with forged or stored custom role grants', async () => {
    await call('post', `${prefix}/users/customer/grant-admin`).expect(403);
    await call('post', `${prefix}/users/peer/revoke-admin`)
      .send({ newRole: 'customer' })
      .expect(403);
    await call('post', `${prefix}/users`)
      .send({
        name: 'Fixture',
        email: 'newadmin@example.invalid',
        password: 'Password123',
        role: 'admin',
      })
      .expect(403);
    expect(db.updateOne).not.toHaveBeenCalled();
    expect(db.insertOne).not.toHaveBeenCalled();
    expect(mockDrop).not.toHaveBeenCalled();
  });

  test('only current owner can grant/revoke peer privileges, preserving the owner and revoking prior cookies', async () => {
    const oldCustomer = token('customer');
    await call('post', `${prefix}/users/customer/grant-admin`, 'owner').expect(200);
    expect(mockRows.get('customer').role).toBe('admin');
    expect(mockRows.get('customer').accessChangedAt).toEqual(expect.any(String));
    expect(mockDrop).toHaveBeenCalledWith('customer');
    await call('get', '/api/v2/admin/users', 'customer', oldCustomer).expect(401);
    await call('get', '/api/v2/admin/users', 'customer', fresh('customer')).expect(200);
    const oldAdmin = fresh('customer');
    await new Promise(resolve => setTimeout(resolve, 3));
    await call('post', `${prefix}/users/customer/revoke-admin`, 'owner')
      .send({ newRole: 'customer' })
      .expect(200);
    await call('get', '/api/v2/admin/users', 'customer', oldAdmin).expect(401);
    await call('post', `${prefix}/users/owner/revoke-admin`, 'owner').expect(403);
  });

  test('rejects reserved owner addresses and protected peer edit/delete before any mutation', async () => {
    for (const target of ['owner', 'peer', 'support']) {
      await call('put', `${prefix}/users/${target}`)
        .send({ email: 'changed@example.invalid', verified: true })
        .expect(403);
      await call('delete', `${prefix}/users/${target}`).expect(403);
    }
    await call('put', `${prefix}/users/customer`)
      .send({ email: 'owner@example.invalid' })
      .expect(400);
    await call('post', `${prefix}/users`)
      .send({
        name: 'Fixture',
        email: 'owner@example.invalid',
        password: 'Password123',
        role: 'customer',
      })
      .expect(409);
    expect(db.updateOne).not.toHaveBeenCalled();
    expect(db.insertOne).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

test('v2 role or permission boundaries reject nonowner administrators, forged grants and raw owner roles', async () => {
  await call('put', '/api/v2/admin/users/customer').send({ role: 'admin' }).expect(403);
  await call('put', '/api/v2/admin/users/customer').send({ role: 'moderator' }).expect(403);
  await call('put', '/api/v2/admin/users/peer').send({ role: 'customer' }).expect(403);
  await call('put', '/api/v2/admin/users/peer')
    .send({ email: 'changed@example.invalid' })
    .expect(403);
  await call('delete', '/api/v2/admin/users/peer').expect(403);
  await call('post', '/api/v2/admin/users/customer/permissions')
    .send({ permission: 'admin:users:read' })
    .expect(403);
  await call('get', '/api/v2/admin/users', 'raw-owner').expect(403);
  expect(db.updateOne).not.toHaveBeenCalled();
  expect(mockDelete).not.toHaveBeenCalled();
});

test('owner can grant/revoke ordinary custom permissions; old cookies are revoked and owner privileges cannot be delegated', async () => {
  const old = token('customer');
  await call('post', '/api/v2/admin/users/customer/permissions', 'owner')
    .send({ permission: 'admin:users:grant-admin' })
    .expect(403);
  expect(db.updateOne).not.toHaveBeenCalled();
  await call('post', '/api/v2/admin/users/customer/permissions', 'owner')
    .send({ permission: 'admin:users:read' })
    .expect(200);
  expect(mockRows.get('customer').customPermissions).toEqual(['admin:users:read']);
  await call('get', '/api/v2/admin/users', 'customer', old).expect(401);
  const withPermission = fresh('customer');
  await call('get', '/api/v2/admin/users', 'customer', withPermission).expect(200);
  await new Promise(resolve => setTimeout(resolve, 3));
  await call(
    'delete',
    `/api/v2/admin/users/customer/permissions/${encodeURIComponent('admin:users:read')}`,
    'owner'
  ).expect(200);
  expect(mockRows.get('customer').customPermissions).toEqual([]);
  await call('get', '/api/v2/admin/users', 'customer', withPermission).expect(401);
  await call('get', '/api/v2/admin/users', 'customer', fresh('customer')).expect(403);
  // Existing read-only support account still retains its intended permission.
  await call('get', '/api/v2/admin/users', 'support').expect(200);
});

test('admin email edits mark new address pending, clear previous reset links and revoke previous identity proof', async () => {
  const old = token('customer');
  await call('put', '/api/admin/users/customer')
    .send({ email: 'new@example.invalid', verified: true })
    .expect(200);
  expect(mockRows.get('customer')).toMatchObject({
    email: 'new@example.invalid',
    verified: false,
    emailVerified: false,
    verificationMethod: 'pending',
  });
  expect(mockRows.get('customer').resetToken).toBeUndefined();
  expect(mockDrop).toHaveBeenCalledWith('customer');
  await call('get', '/api/v2/admin/users', 'customer', old).expect(401);
  expect(mockAudit).toHaveBeenCalledWith(
    expect.objectContaining({
      details: expect.objectContaining({ changedFields: ['email'] }),
    })
  );
});

test('role grant requires the owner still to be the owner at the point of mutation', async () => {
  const original = db.findOne.getMockImplementation();
  let ownerReads = 0;
  db.findOne.mockImplementation(async (collection, query) => {
    if (collection === 'users' && query.id === 'owner' && ++ownerReads === 2) {
      mockRows.get('owner').role = 'customer';
    }
    return original(collection, query);
  });
  try {
    await call('post', '/api/admin/users/customer/grant-admin', 'owner').expect(403);
    expect(mockRows.get('customer').role).toBe('customer');
    expect(db.updateOne).not.toHaveBeenCalled();
  } finally {
    db.findOne.mockImplementation(original);
  }
});

test('only the configured owner can create another administrator; configured owner address remains reserved without a seeded row', async () => {
  await call('post', '/api/admin/users', 'owner')
    .send({
      name: 'Synthetic New Admin',
      email: 'new-administrator@example.invalid',
      password: 'Password123',
      role: 'admin',
    })
    .expect(200);
  const created = [...mockRows.values()].find(
    record => record.email === 'new-administrator@example.invalid'
  );
  expect(created).toMatchObject({ role: 'admin', verified: true, createdBy: 'owner' });
  expect(created.passwordHash).not.toBe('Password123');
  mockRows.delete('owner');
  db.insertOne.mockClear();
  await call('post', '/api/v1/admin/users')
    .send({
      name: 'Synthetic Reserved Address',
      email: 'owner@example.invalid',
      password: 'Password123',
      role: 'customer',
    })
    .expect(409);
  expect(db.insertOne).not.toHaveBeenCalled();
});

test('only the current owner can inspect or recheck pending closure billing', async () => {
  const path = '/api/v2/admin/billing/closure-cases';
  await request(app).get(path).expect(401);
  await call('get', path, 'admin').expect(403);
  await call('post', `${path}/00000000-0000-4000-8000-000000000001/recheck`, 'peer').expect(403);
  expect(db.findWithOptions).not.toHaveBeenCalled();
  const res = await call('get', path, 'owner')
    .expect('Cache-Control', 'private, no-store')
    .expect(200);
  expect(res.body).toEqual({ cases: [], more: false });
  await call('get', `${path}?offset=-1`, 'owner').expect(400);
  await call('post', `${path}/not-a-case/recheck`, 'owner').expect(404);
  await call('post', `${path}/00000000-0000-4000-8000-000000000001/recheck`, 'owner').expect(404);
});

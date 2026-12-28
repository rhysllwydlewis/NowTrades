'use strict';

const { randomUUID } = require('node:crypto');
const express = require('express');
const request = require('supertest');
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    const id = req.get('fixture-user');
    if (!id) {
      return res.status(401).json({ error: 'Unauthenticated' });
    }
    req.user = { id, role: req.get('fixture-role') || 'customer' };
    next();
  },
  requireVerifiedUser: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../db-unified', () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  updateOne: jest.fn(),
}));
const db = require('../../db-unified');
const app = express().use(express.json()).use('/api/me/plans', require('../../routes/plans'));

const owner = 'owner-a';
const planId = 'project-a';
const route = `/api/me/plans/${planId}/workspace`;
let records;
const req = (method, path = route) =>
  request(app)[method](path).set('fixture-user', owner).set('X-Project-Account', owner);
const contact = (extra = {}) => ({
  id: randomUUID(),
  name: 'Alex Morgan',
  role: 'Electrician',
  notes: 'Site notes',
  ...extra,
});
const task = (extra = {}) => ({
  id: randomUUID(),
  label: 'Confirm access',
  dueDate: '2027-06-12',
  done: false,
  ...extra,
});
const desired = (extra = {}) => ({
  baseVersion: '',
  contacts: [contact()],
  tasks: [task()],
  ...extra,
});
function matches(record, filter) {
  return Object.entries(filter).every(([key, value]) =>
    value && typeof value === 'object' && '$in' in value
      ? value.$in.includes(record[key])
      : record[key] === value
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  records = [
    {
      id: planId,
      userId: owner,
      name: 'Fixture kitchen',
      eventType: 'Renovation',
      budget: '5000',
      timeline: [{ title: 'Existing schedule' }],
    },
    { id: 'project-b', userId: 'owner-b', name: 'Private loft', eventType: 'Renovation' },
    { id: 'legacy', userId: owner, supplierId: 'old-shortlist' },
  ];
  db.findOne.mockImplementation(async (_collection, filter) =>
    structuredClone(records.find(row => matches(row, filter)) || null)
  );
  db.find.mockImplementation(async (_collection, filter) =>
    structuredClone(records.filter(row => matches(row, filter)))
  );
  db.updateOne.mockImplementation(async (_collection, filter, update) => {
    const row = records.find(record => matches(record, filter));
    if (!row) {
      return false;
    }
    Object.assign(row, structuredClone(update.$set));
    return true;
  });
});

test('workspace requires current selected account and real owned project; no foreign/legacy exposure', async () => {
  await request(app).get(route).expect(401);
  await request(app).get(route).set('fixture-user', owner).expect(400);
  await request(app)
    .get(route)
    .set('fixture-user', 'owner-b')
    .set('X-Project-Account', owner)
    .expect(409);
  await request(app)
    .get(route)
    .set('fixture-user', 'owner-b')
    .set('X-Project-Account', 'owner-b')
    .expect(404);
  await req('get', '/api/me/plans/legacy/workspace').expect(404);
  await request(app)
    .get(route)
    .set('fixture-user', owner)
    .set('X-Project-Account', owner)
    .set('fixture-role', 'supplier')
    .expect(403);
  const response = await req('get').expect(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body.workspace).toEqual({ planId, version: '', contacts: [], tasks: [] });
  expect(db.updateOne).not.toHaveBeenCalled();
});

test('creates, edits, removes and reloads only workspace fields; general plan list omits selected private details', async () => {
  const data = desired();
  const saved = await req('put').send(data).expect(200);
  const first = saved.body.workspace;
  expect(first).toMatchObject({ planId, contacts: data.contacts, tasks: data.tasks });
  expect(first.version).toMatch(/^[0-9a-f-]{36}$/);
  expect(records[0].budget).toBe('5000');
  expect(records[0].timeline).toEqual([{ title: 'Existing schedule' }]);
  const changed = await req('put')
    .send({
      baseVersion: first.version,
      contacts: [],
      tasks: [{ ...data.tasks[0], done: true, dueDate: null }],
    })
    .expect(200);
  expect(changed.body.workspace.version).not.toBe(first.version);
  expect((await req('get').expect(200)).body.workspace).toEqual(changed.body.workspace);
  const list = await req('get', '/api/me/plans').expect(200);
  expect(list.body.plans[0].projectContacts).toBeUndefined();
  expect(list.body.plans[0].projectChecklist).toBeUndefined();
  expect(list.body.plans[0].detailsVersion).toBeUndefined();
  expect(list.body.plans.map(row => row.id)).toEqual([planId]);
});

test('stale drafts cannot overwrite a concurrent winner; identical retry returns established version without an extra write', async () => {
  const a = desired();
  const b = desired();
  const results = await Promise.all([req('put').send(a), req('put').send(b)]);
  expect(results.map(response => response.status).sort()).toEqual([200, 409]);
  const winner = results.find(response => response.status === 200).body.workspace;
  const loser = results.find(response => response.status === 409);
  expect(loser.body.code).toBe('WORKSPACE_CHANGED');
  const original = winner.contacts[0].id === a.contacts[0].id ? a : b;
  db.updateOne.mockClear();
  const retry = await req('put').send(original).expect(200);
  expect(retry.body.replayed).toBe(true);
  expect(retry.body.workspace).toEqual(winner);
  expect(db.updateOne).not.toHaveBeenCalled();
  expect((await req('get').expect(200)).body.workspace).toEqual(winner);
});

test.each([
  { baseVersion: null },
  { contacts: null },
  { contacts: [{ id: 'bad', name: 'X' }] },
  { contacts: [contact({ name: '   ' })] },
  { contacts: [contact({ notes: 'x'.repeat(1001) })] },
  { contacts: [contact({ secret: 'unexpected' })] },
  { tasks: [task({ dueDate: '2027-02-29' })] },
  { tasks: [task({ done: 'false' })] },
  { tasks: [task({ dueDate: 'next Monday' })] },
  { tasks: [task({ label: 'x\u0000x' })] },
  { tasks: [task({ dueDate: '2027-13-01' })] },
  { tasks: Array.from({ length: 201 }, () => task()) },
  { projectId: 'wrong-project' },
])('refuses malformed or oversized workspace writes without persistence (%j)', async invalid => {
  await req('put').send(desired(invalid)).expect(400);
  expect(db.updateOne).not.toHaveBeenCalled();
});

test('does not misreport failed persistence or treat corrupt stored account data as empty', async () => {
  db.updateOne.mockResolvedValueOnce(false);
  await req('put').send(desired()).expect(500);
  records[0].projectContacts = [{ id: 'invalid historical shape', name: 'Private original' }];
  await req('get').expect(500);
  expect(records[0].projectContacts).toEqual([
    { id: 'invalid historical shape', name: 'Private original' },
  ]);
});

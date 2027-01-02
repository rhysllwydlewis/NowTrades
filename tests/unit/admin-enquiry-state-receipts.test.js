'use strict';

jest.mock('../../middleware/auth', () => ({
  authRequired(req, _res, next) {
    req.user = { id: 'fixture-admin', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(),
  updateOne: jest.fn(),
  read: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const db = require('../../db-unified');
const app = express();
app.use(express.json());
app.use('/external', require('../../routes/admin-external-contacts'));
app.use('/api/admin', require('../../routes/admin'));

let rows;
function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) =>
    value && typeof value === 'object' && '$exists' in value
      ? Object.hasOwn(row, key) === value.$exists
      : row[key] === value
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  rows = {
    external_contacts: [{ id: 'fixture', status: 'new', notes: [] }],
    contact_enquiries: [{ id: 'fixture', status: 'new', assignedTo: null, responses: [] }],
  };
  db.read.mockImplementation(async collection => structuredClone(rows[collection] || []));
  db.findOne.mockImplementation(async (collection, filter) =>
    structuredClone(rows[collection]?.find(row => matches(row, filter)) || null)
  );
  db.updateOne.mockImplementation(async (collection, filter, patch) => {
    const row = rows[collection]?.find(item => matches(item, filter));
    if (!row) {
      return false;
    }
    Object.assign(row, patch.$set);
    if (patch.$push?.notes) {
      row.notes.push(patch.$push.notes);
    }
    return true;
  });
});

test.each(['/external', '/api/admin/contact-enquiries'])(
  'unavailable list: %s reports an error',
  async url => {
    db.read.mockRejectedValueOnce(new Error('fixture read unavailable'));
    await request(app).get(url).expect(500);
  }
);

test('external contact pages remain capped, filtered and stable across equal timestamps', async () => {
  const fixture = Array.from({ length: 240 }, (_, i) => ({
    id: `case-${String(i).padStart(3, '0')}`,
    source: 'vexi',
    status: i % 2 === 0 ? 'new' : 'archived',
    subject: i % 2 === 0 ? 'Synthetic matched subject' : 'Unrelated fixture',
    createdAt: '2026-12-10T00:00:00.000Z',
  }));
  rows.external_contacts = [...fixture].reverse();
  const filtered = fixture.filter(row => row.status === 'new');
  const query = '/external?source=vexi&status=new&search=matched&limit=200';
  const first = await request(app).get(query).expect(200);
  expect(first.body.items).toEqual(filtered.slice(0, 100));
  expect(first.body.total).toBe(120);
  expect(first.body.summary).toMatchObject({ total: 120, new: 120, archived: 0, vexi: 120 });
  // A later request may receive the same stored rows in another order.
  rows.external_contacts = [...fixture.slice(70), ...fixture.slice(0, 70)];
  const next = await request(app).get(`${query}&skip=100`).expect(200);
  expect(next.body.items).toEqual(filtered.slice(100));
  expect(next.body.summary).toEqual(first.body.summary);
  const empty = await request(app).get(`${query}&skip=240`).expect(200);
  expect(empty.body.items).toEqual([]);
  expect(empty.body.total).toBe(120);
  const defaults = await request(app).get('/external').expect(200);
  expect(defaults.body.items).toEqual(fixture.slice(0, 50));
  const ascending = await request(app).get('/external?sort=createdAt:asc&limit=100').expect(200);
  expect(ascending.body.items).toEqual(fixture.slice(0, 100));
  expect(db.updateOne).not.toHaveBeenCalled();
});

test.each([
  'limit=-1',
  'limit=0',
  'limit=1.5',
  'limit=bad',
  'limit=1&limit=2',
  'skip=-1',
  'skip=1.5',
  'skip=bad',
  'skip=9007199254740992',
])('external contact list rejects invalid pagination before reading: %s', async query => {
  await request(app).get(`/external?${query}`).expect(400);
  expect(db.read).not.toHaveBeenCalled();
});

test('external detail does not fabricate read receipt', async () => {
  db.updateOne.mockResolvedValueOnce(false);
  await request(app).get('/external/fixture').expect(500);
  expect(rows.external_contacts[0].readAt).toBeUndefined();
  const result = await request(app).get('/external/fixture').expect(200);
  expect(result.body.contact.readAt).toEqual(rows.external_contacts[0].readAt);
});

test.each([
  ['patch', '/external/fixture', 'external_contacts', 'in_review', 'contact'],
  ['put', '/api/admin/contact-enquiries/fixture', 'contact_enquiries', 'in_progress', 'enquiry'],
])(
  'confirmed %s status updates distinguish unchanged, failure and stale conflict',
  async (method, url, collection, status, responseKey) => {
    const unchanged = await request(app)
      [method](url)
      .send({ status: 'new', expectedUpdatedAt: null })
      .expect(200);
    expect(unchanged.body.changed).toBe(false);
    expect(db.updateOne).not.toHaveBeenCalled();
    db.updateOne.mockResolvedValueOnce(false);
    await request(app)[method](url).send({ status, expectedUpdatedAt: null }).expect(500);
    expect(rows[collection][0].status).toBe('new');
    const saved = await request(app)
      [method](url)
      .send({ status, expectedUpdatedAt: null })
      .expect(200);
    expect(saved.body).toMatchObject({
      changed: true,
      [responseKey]: { status, updatedAt: rows[collection][0].updatedAt },
    });
    await request(app)[method](url).send({ status: 'new', expectedUpdatedAt: null }).expect(409);
    expect(rows[collection][0].status).toBe(status);
    db.updateOne.mockImplementationOnce(async () => {
      rows[collection][0].status = collection === 'external_contacts' ? 'archived' : 'closed';
      return false;
    });
    await request(app)
      [method](url)
      .send({ status: 'new', expectedUpdatedAt: rows[collection][0].updatedAt })
      .expect(409);
  }
);

test('external note endpoint reports missing record and failed write, confirms genuine append only', async () => {
  await request(app).post('/external/missing/notes').send({ body: 'Fixture note' }).expect(404);
  db.updateOne.mockResolvedValueOnce(false);
  await request(app).post('/external/fixture/notes').send({ body: 'Fixture note' }).expect(500);
  expect(rows.external_contacts[0].notes).toHaveLength(0);
  const result = await request(app)
    .post('/external/fixture/notes')
    .send({ body: 'Fixture note' })
    .expect(201);
  expect(rows.external_contacts[0].notes).toEqual([result.body.note]);
});

test.each([{}, [], 42, true])(
  'refuses a non-scalar assignee before writing (%p)',
  async assignedTo => {
    await request(app)
      .put('/api/admin/contact-enquiries/fixture')
      .send({ assignedTo, expectedUpdatedAt: null })
      .expect(400);
    expect(db.updateOne).not.toHaveBeenCalled();
    expect(rows.contact_enquiries[0].assignedTo).toBeNull();
  }
);

test('note append retries against a newer concurrent revision, without duplicate notes', async () => {
  const current = rows.external_contacts[0];
  db.updateOne.mockImplementationOnce(async (_collection, filter) => {
    expect(filter.updatedAt).toEqual({ $exists: false });
    current.status = 'in_review';
    current.updatedAt = '2030-01-01T00:00:00.000Z';
    current.notes.push({ id: 'concurrent-note', body: 'Other fixture' });
    return false;
  });
  const result = await request(app)
    .post('/external/fixture/notes')
    .send({ body: 'My fixture' })
    .expect(201);
  expect(rows.external_contacts[0].updatedAt).toBe('2030-01-01T00:00:00.001Z');
  expect(rows.external_contacts[0].status).toBe('in_review');
  expect(rows.external_contacts[0].notes.map(note => note.id)).toEqual([
    'concurrent-note',
    result.body.note.id,
  ]);
  expect(db.updateOne.mock.calls[0][2].$push.notes.id).toBe(result.body.note.id);
});

'use strict';

const mockCollections = new Map();
const mockRows = name => mockCollections.get(name) || [];

jest.mock('../../db-unified', () => ({
  findOne: jest.fn(
    async (name, filter) => mockRows(name).find(row => row.id === filter.id) || null
  ),
  find: jest.fn(async (name, filter) =>
    mockRows(name).filter(row => !filter.role || row.role === filter.role)
  ),
  read: jest.fn(async name => mockRows(name)),
  insertOne: jest.fn(async (name, document) => {
    if (mockRows(name).some(row => row.id === document.id)) {
      return null;
    }
    mockCollections.set(name, [...mockRows(name), { ...document }]);
    return document;
  }),
  insertIfAbsent: jest.fn(async (name, filter, document) => {
    const existing = mockRows(name).find(row => row.id === filter.id);
    if (existing) return { inserted: false, document: existing };
    mockCollections.set(name, [...mockRows(name), { ...document }]);
    return { inserted: true, document };
  }),
  updateOne: jest.fn(async (name, filter, updates) => {
    const index = mockRows(name).findIndex(
      row =>
        row.id === filter.id &&
        (!Object.hasOwn(filter, 'updatedAt') ||
          (filter.updatedAt?.$exists === false
            ? row.updatedAt === undefined
            : row.updatedAt === filter.updatedAt))
    );
    if (index < 0) {
      return false;
    }
    mockRows(name)[index] = { ...mockRows(name)[index], ...updates };
    return true;
  }),
}));
jest.mock('../../services/notifyAdmins.service', () => ({ notifyAdmins: jest.fn() }));
jest.mock('../../utils/postmark', () => ({
  sendMail: jest.fn(),
  FROM_SUPPORT: 'support@example.test',
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const service = require('../../services/contentReviewTask.service');

describe('persistent content review tasks', () => {
  beforeEach(() => mockCollections.clear());

  test('creates one article and one policy task per month idempotently', async () => {
    const now = new Date('2026-08-06T12:00:00Z');
    expect((await service.ensureMonthlyTasks(now)).created).toHaveLength(2);
    expect((await service.ensureMonthlyTasks(now)).created).toHaveLength(0);
    expect(await service.listTasks()).toHaveLength(2);
  });

  test('requires a recorded outcome before completion', async () => {
    await service.ensureMonthlyTasks(new Date('2026-08-06T12:00:00Z'));
    await expect(
      service.updateTask('article-review-2026-08', { status: 'completed' }, { id: 'admin-1' })
    ).rejects.toThrow('requires an outcome');
    const task = await service.updateTask(
      'article-review-2026-08',
      { status: 'completed', outcome: 'no_change', note: 'Checked all guides.' },
      { id: 'admin-1' }
    );
    expect(task).toEqual(
      expect.objectContaining({ status: 'completed', outcome: 'no_change', completedBy: 'admin-1' })
    );
  });

  test('keeps a review requiring work outstanding until its separately attributed follow-up is closed', async () => {
    const id = 'policy-fixture';
    mockCollections.set(service.TASK_COLLECTION, [
      {
        id,
        status: 'open',
        outcome: null,
        note: '',
        assignedTo: null,
        updatedAt: '2026-12-01T10:00:00Z',
      },
    ]);
    const review = await service.updateTask(
      id,
      {
        status: 'completed',
        outcome: 'policy_update_required',
        note: 'Checked wording',
        expectedUpdatedAt: '2026-12-01T10:00:00Z',
      },
      { id: 'fixture-admin' }
    );
    expect(review).toMatchObject({
      status: 'completed',
      completedBy: 'fixture-admin',
      followUp: { id: id + ':follow-up', status: 'open', owner: null, dueDate: null },
    });
    const assigned = await service.updateTask(
      id,
      {
        expectedUpdatedAt: review.updatedAt,
        followUp: { operation: 'assign', owner: 'Fixture owner', dueDate: '2027-01-31' },
      },
      { id: 'fixture-admin' }
    );
    expect(assigned.followUp).toMatchObject({
      status: 'open',
      owner: 'Fixture owner',
      dueDate: '2027-01-31',
    });
    await expect(
      service.updateTask(
        id,
        {
          expectedUpdatedAt: review.updatedAt,
          followUp: { operation: 'close', note: 'stale evidence' },
        },
        { id: 'fixture-admin' }
      )
    ).rejects.toThrow('changed');
    await expect(
      service.updateTask(
        id,
        {
          expectedUpdatedAt: assigned.updatedAt,
          followUp: { operation: 'close', note: '  ' },
        },
        { id: 'fixture-admin' }
      )
    ).rejects.toThrow('evidence');
    const closed = await service.updateTask(
      id,
      {
        expectedUpdatedAt: assigned.updatedAt,
        followUp: { operation: 'close', note: 'Reviewed change and retained the decision.' },
      },
      { id: 'fixture-reviewer' }
    );
    expect(closed).toMatchObject({
      note: 'Checked wording',
      completedBy: 'fixture-admin',
      followUp: {
        status: 'closed',
        owner: 'Fixture owner',
        dueDate: '2027-01-31',
        closedBy: 'fixture-reviewer',
        closureNote: 'Reviewed change and retained the decision.',
        closedAt: expect.any(String),
      },
    });
    expect((await service.listTasks({ requireCurrent: true }))[0]).toEqual(closed);
    await expect(
      service.updateTask(id, { status: 'completed', outcome: 'no_change' }, { id: 'fixture-admin' })
    ).rejects.toThrow('cannot be overwritten');
  });

  test('shows a legacy completed action review as unrecorded until evidence exists, without inventing ownership or closure', async () => {
    const id = 'legacy-policy';
    mockCollections.set(service.TASK_COLLECTION, [
      { id, status: 'completed', outcome: 'solicitor_review_required' },
    ]);
    const [row] = await service.listTasks({ requireCurrent: true });
    expect(row.followUp).toMatchObject({
      status: 'unrecorded',
      owner: null,
      dueDate: null,
      closedAt: null,
    });
    expect(mockRows(service.TASK_COLLECTION)[0]).not.toHaveProperty('followUp');
    await expect(
      service.updateTask(
        id,
        { followUp: { operation: 'close', note: 'fixture' } },
        { id: 'ops-bot' }
      )
    ).rejects.toThrow('administrator');
    const db = require('../../db-unified');
    db.updateOne.mockResolvedValueOnce(false);
    await expect(
      service.updateTask(
        id,
        { followUp: { operation: 'assign', owner: 'Fixture', dueDate: '2027-01-31' } },
        { id: 'fixture-admin' }
      )
    ).rejects.toThrow('could not be saved');
    expect(mockRows(service.TASK_COLLECTION)[0]).not.toHaveProperty('followUp');
  });

  test('does not describe missing monthly tasks with unconfirmed persistence as no new tasks', async () => {
    const db = require('../../db-unified');
    db.insertIfAbsent.mockResolvedValueOnce({
      inserted: true,
      document: { id: 'article-review-2026-08' },
    });
    await expect(service.ensureMonthlyTasks(new Date('2026-08-06T12:00:00Z'))).rejects.toThrow(
      'could not be confirmed'
    );
    expect(mockRows(service.TASK_COLLECTION)).toHaveLength(0);
    db.findOne.mockRejectedValueOnce(new Error('Fixture unavailable'));
    await expect(service.ensureMonthlyTasks()).rejects.toThrow('Fixture unavailable');
  });

  test('does not declare a missing product review already recorded when persistence is unconfirmed', async () => {
    const db = require('../../db-unified');
    db.insertIfAbsent.mockResolvedValueOnce({ inserted: false, document: null });
    const input = {
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      files: ['public/privacy.html'],
    };
    await expect(service.createProductChangeTask(input)).rejects.toThrow('could not be confirmed');
    expect(mockRows(service.TASK_COLLECTION)).toHaveLength(0);
    const created = await service.createProductChangeTask(input);
    expect(created).toMatchObject({ created: true, task: { source: { headSha: input.headSha } } });
    expect(await service.createProductChangeTask(input)).toEqual({
      created: false,
      task: created.task,
    });
  });

  test('distinguishes confirmed default settings from unavailable or failed persistence', async () => {
    const db = require('../../db-unified');
    expect(await service.getSettings()).toEqual(service.DEFAULT_SETTINGS);
    db.findOne.mockRejectedValueOnce(new Error('Fixture unavailable'));
    await expect(service.getSettings()).rejects.toThrow('Fixture unavailable');
    db.insertIfAbsent.mockResolvedValueOnce({ inserted: false, document: null });
    await expect(
      service.updateSettings({ emailDigestEnabled: true }, { id: 'fixture-admin' })
    ).rejects.toThrow('could not be confirmed');
    mockCollections.set(service.SETTINGS_COLLECTION, [
      { id: 'content-review-automation', emailDigestEnabled: 'unknown' },
    ]);
    await expect(service.getSettings()).rejects.toThrow('unavailable');
    mockCollections.clear();
    await service.updateSettings({ emailDigestEnabled: false }, { id: 'fixture-admin' });
    db.updateOne.mockResolvedValueOnce(false);
    await expect(
      service.updateSettings({ emailDigestEnabled: true }, { id: 'fixture-admin' })
    ).rejects.toThrow('could not be confirmed');
    expect((await service.getSettings()).emailDigestEnabled).toBe(false);
  });

  test('stores settings in the database instead of rewriting deployed source files', async () => {
    const settings = await service.updateSettings({ emailDigestEnabled: true }, { id: 'admin-1' });
    expect(settings.emailDigestEnabled).toBe(true);
    expect((await service.getSettings()).emailDigestEnabled).toBe(true);
  });

  test('keeps the deployment comparison baseline server-managed', async () => {
    const attempted = await service.updateSettings(
      { lastInspectedDeploymentSha: 'a'.repeat(40) },
      { id: 'admin-1' }
    );
    expect(attempted.lastInspectedDeploymentSha).toBeNull();
    const recorded = await service.updateSettings(
      { lastInspectedDeploymentSha: 'b'.repeat(40) },
      { id: 'system' }
    );
    expect(recorded.lastInspectedDeploymentSha).toBe('b'.repeat(40));
  });
});

test('an ordinary digest preference update preserves a disjoint confirmed setting change', async () => {
  const db = require('../../db-unified');
  mockCollections.clear();
  await service.updateSettings(
    { emailDigestEnabled: false, lastInspectedDeploymentSha: 'fixture-old' },
    { id: 'system' }
  );
  const original = db.findOne.getMockImplementation();
  let proceed;
  let read;
  const waiting = new Promise(resolve => {
    proceed = resolve;
  });
  const inspected = new Promise(resolve => {
    read = resolve;
  });
  db.findOne.mockImplementationOnce(async (...args) => {
    const snapshot = await original(...args);
    read();
    await waiting;
    return snapshot;
  });
  const staff = service.updateSettings({ emailDigestEnabled: true }, { id: 'fixture-admin' });
  await inspected;
  await service.updateSettings({ lastInspectedDeploymentSha: 'fixture-new' }, { id: 'system' });
  proceed();
  await staff;
  expect(await service.getSettings()).toMatchObject({
    emailDigestEnabled: true,
    lastInspectedDeploymentSha: 'fixture-new',
  });
});

test('a concurrent first settings write keeps the other explicitly confirmed field', async () => {
  const db = require('../../db-unified');
  mockCollections.clear();
  const original = db.findOne.getMockImplementation();
  let release;
  let inspected;
  const wait = new Promise(resolve => {
    release = resolve;
  });
  const read = new Promise(resolve => {
    inspected = resolve;
  });
  db.findOne.mockImplementationOnce(async (...args) => {
    const snapshot = await original(...args);
    inspected();
    await wait;
    return snapshot;
  });
  const staff = service.updateSettings({ emailDigestEnabled: true }, { id: 'fixture-admin' });
  await read;
  await service.updateSettings({ lastInspectedDeploymentSha: 'fixture-new' }, { id: 'system' });
  release();
  await staff;
  expect(await service.getSettings()).toMatchObject({
    emailDigestEnabled: true,
    lastInspectedDeploymentSha: 'fixture-new',
    enabled: true,
  });
  expect(mockRows(service.SETTINGS_COLLECTION)).toHaveLength(1);
});

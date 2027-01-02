'use strict';

const { recordReportDecision } = require('../../services/adminReportDecision.service');

const timestamp = '2027-01-01T10:00:00.000Z';
function fixture(overrides = {}) {
  let row = {
    id: 'fixture-report', type: 'review', reason: 'other', targetId: 'fixture-target',
    status: 'pending', updatedAt: timestamp, details: 'Synthetic private case text',
    reporterEmail: 'fixture@example.invalid', ...overrides,
  };
  const audits = [];
  const db = {
    findOne: jest.fn(async (collection, filter) => structuredClone(
      collection === 'audit_logs' ? audits.find(entry => entry.id === filter.id) || null : row
    )),
    updateOne: jest.fn(async (_collection, filter, update) => {
      const matching = Object.entries(filter).every(([field, value]) =>
        value?.$exists === false ? !Object.hasOwn(row, field) : row[field] === value
      );
      if (!matching) {return false;}
      row = { ...row, ...update.$set };
      return true;
    }),
    withTransaction: jest.fn(async work => {
      const previous = structuredClone(row);
      const auditCount = audits.length;
      try {
        return await work();
      } catch (error) {
        row = previous;
        audits.splice(auditCount);
        throw error;
      }
    }),
  };
  const auditLog = jest.fn(async event => {
    const entry = { id: 'fixture-audit', ...event };
    audits.push(entry);
    return entry;
  });
  const resolve = ({ status = 'pending', revision = timestamp, dismiss = false } = {}) =>
    recordReportDecision({
      db, auditLog, auditAction: dismiss ? 'report_dismissed' : 'report_resolved',
      id: 'fixture-report', expectedStatus: status, expectedUpdatedAt: revision,
      changes: {
        status: dismiss ? 'dismissed' : 'resolved',
        resolution: dismiss ? 'invalid' : 'valid',
        action: 'no_action',
        resolutionNotes: 'Synthetic decision note',
      },
      actor: { id: 'fixture-admin', email: 'admin@example.invalid' },
    });
  return { db, auditLog, resolve, audits, row: () => row };
}

test('the current decision, readback and audit agree; receipt remains a minimal summary', async () => {
  const f = fixture();
  const receipt = await f.resolve();
  expect(f.db.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
    requireRollback: true,
    lockCollections: ['reports', 'audit_logs'],
  });
  expect(f.db.updateOne).toHaveBeenCalledWith(
    'reports', { id: 'fixture-report', status: 'pending', updatedAt: timestamp },
    { $set: expect.objectContaining({ status: 'resolved', resolution: 'valid', action: 'no_action' }) },
    { throwOnError: true, requireCurrent: true },
  );
  expect(f.db.findOne).toHaveBeenCalledTimes(3);
  expect(f.db.findOne).toHaveBeenCalledWith('audit_logs', { id: 'fixture-audit' }, { throwOnError: true, requireCurrent: true });
  expect(receipt).toMatchObject({
    id: 'fixture-report', status: 'resolved', resolution: 'valid',
    resolvedBy: 'fixture-admin', updatedAt: f.row().updatedAt,
  });
  expect(Date.parse(receipt.updatedAt)).toBeGreaterThan(Date.parse(timestamp));
  expect(receipt).not.toHaveProperty('details');
  expect(receipt).not.toHaveProperty('reporterEmail');
  expect(receipt).not.toHaveProperty('resolutionNotes');
  expect(receipt).not.toHaveProperty('targetId');
  expect(f.audits).toHaveLength(1);
  expect(f.audits[0].details).toMatchObject({
    previousStatus: 'pending', previousUpdatedAt: timestamp,
    decisionUpdatedAt: receipt.updatedAt, resolution: 'valid', action: 'no_action',
  });
});

test.each([
  { revision: '2027-01-01T09:00:00.000Z' }, { status: 'reviewing' }, { revision: null },
])('rejects an outdated reviewed version or status without writing (%j)', async options => {
  const f = fixture();
  await expect(f.resolve(options)).rejects.toMatchObject({ status: 409 });
  expect(f.db.updateOne).not.toHaveBeenCalled();
  expect(f.auditLog).not.toHaveBeenCalled();
});

test.each(['resolved', 'dismissed'])('a terminal %s report cannot receive another decision', async status => {
  const f = fixture({ status });
  await expect(f.resolve({ status, dismiss: true })).rejects.toMatchObject({ status: 409 });
  expect(f.db.updateOne).not.toHaveBeenCalled();
  expect(f.auditLog).not.toHaveBeenCalled();
});

test('a legacy report without a revision requires explicit null and fences true absence', async () => {
  const f = fixture();
  delete f.row().updatedAt;
  const receipt = await f.resolve({ revision: null, dismiss: true });
  expect(receipt).toMatchObject({ status: 'dismissed', resolution: 'invalid' });
  expect(f.db.updateOne.mock.calls[0][1]).toEqual({
    id: 'fixture-report', status: 'pending', updatedAt: { $exists: false },
  });
});

test('a false write result cannot yield a successful decision', async () => {
  const f = fixture();
  f.db.updateOne.mockResolvedValueOnce(false);
  await expect(f.resolve()).rejects.toMatchObject({ status: 503 });
  expect(f.row().status).toBe('pending');
  expect(f.auditLog).not.toHaveBeenCalled();
});

test('a write acknowledgement without persisted readback fails and leaves no audit', async () => {
  const f = fixture();
  f.db.updateOne.mockResolvedValueOnce(true);
  await expect(f.resolve()).rejects.toMatchObject({ status: 503 });
  expect(f.row().status).toBe('pending');
  expect(f.auditLog).not.toHaveBeenCalled();
});

test('audit storage failure rolls back the decision; a new reviewed attempt can save exactly once', async () => {
  const f = fixture();
  f.auditLog.mockResolvedValueOnce(null);
  await expect(f.resolve()).rejects.toMatchObject({ status: 503 });
  expect(f.row().status).toBe('pending');
  expect(f.audits).toHaveLength(0);
  await expect(f.resolve()).resolves.toMatchObject({ status: 'resolved' });
  await expect(f.resolve({ dismiss: true })).rejects.toMatchObject({ status: 409 });
  expect(f.row().status).toBe('resolved');
  expect(f.audits).toHaveLength(1);
});

test('a stale dismissal cannot overwrite a successful resolution from the same original version', async () => {
  const f = fixture();
  const receipt = await f.resolve();
  await expect(f.resolve({ dismiss: true })).rejects.toMatchObject({ status: 409 });
  expect(f.row().updatedAt).toBe(receipt.updatedAt);
  expect(f.row().status).toBe('resolved');
  expect(f.db.updateOne).toHaveBeenCalledTimes(1);
  expect(f.auditLog).toHaveBeenCalledTimes(1);
});

test('a caller cannot omit the reviewed revision and silently decide the current report', async () => {
  const f = fixture();
  await expect(recordReportDecision({
    db: f.db, auditLog: f.auditLog, auditAction: 'report_resolved',
    id: 'fixture-report', expectedStatus: 'pending',
    changes: { status: 'resolved', resolution: 'valid', action: 'no_action', resolutionNotes: '' },
    actor: { id: 'fixture-admin', email: 'admin@example.invalid' },
  })).rejects.toMatchObject({ status: 409 });
  expect(f.db.updateOne).not.toHaveBeenCalled();
  expect(f.auditLog).not.toHaveBeenCalled();
});

test('a lost compare-and-set with changed readback is a conflict, not a success', async () => {
  const f = fixture();
  f.db.findOne.mockResolvedValueOnce(structuredClone(f.row())).mockResolvedValueOnce({
    ...f.row(), status: 'reviewing', updatedAt: '2027-01-01T11:00:00.000Z',
  });
  f.db.updateOne.mockResolvedValueOnce(false);
  await expect(f.resolve()).rejects.toMatchObject({ status: 409 });
  expect(f.auditLog).not.toHaveBeenCalled();
});

test('an acknowledged audit that is not actually stored cannot confirm a decision', async () => {
  const f = fixture();
  f.auditLog.mockResolvedValueOnce({ id: 'unpersisted-fixture-audit' });
  await expect(f.resolve()).rejects.toMatchObject({ status: 503 });
  expect(f.row().status).toBe('pending');
  expect(f.audits).toHaveLength(0);
});

test('an audit with mismatched decision evidence is rolled back with the report', async () => {
  const f = fixture();
  f.auditLog.mockImplementationOnce(async event => {
    const entry = { ...event, id: 'fixture-audit', details: { ...event.details, notes: 'Wrong synthetic note' } };
    f.audits.push(entry);
    return entry;
  });
  await expect(f.resolve()).rejects.toMatchObject({ status: 503 });
  expect(f.row().status).toBe('pending');
  expect(f.audits).toHaveLength(0);
});

test('a genuinely null legacy revision can be reviewed explicitly and yields a new confirmed revision', async () => {
  const f = fixture({ updatedAt: null });
  const receipt = await f.resolve({ revision: null });
  expect(receipt).toMatchObject({ status: 'resolved' });
  expect(f.db.updateOne.mock.calls[0][1]).toEqual({ id: 'fixture-report', status: 'pending', updatedAt: null });
  expect(f.audits).toHaveLength(1);
});

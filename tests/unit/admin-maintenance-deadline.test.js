const { maintenanceDeadline } = require('../../utils/maintenanceDeadline');

const now = Date.parse('2027-01-01T12:00:00.000Z');
const record = { enabled: true, duration: 60, expiresAt: '2027-01-01T12:20:00.000Z' };
const unchanged = { enabled: true, duration: 60, retainExpiresAt: record.expiresAt };

test('a reviewed notice-only change preserves the absolute end', () => {
  expect(maintenanceDeadline(record, { ...unchanged, message: 'Updated' }, now)).toEqual({
    expiresAt: record.expiresAt,
  });
  const elapsed = { ...record, expiresAt: '2027-01-01T11:50:00.000Z' };
  expect(
    maintenanceDeadline(elapsed, { ...unchanged, retainExpiresAt: elapsed.expiresAt }, now)
  ).toEqual({ expiresAt: elapsed.expiresAt });
});

test('a changed or auto-disabled observed window conflicts rather than recreating its deadline', () => {
  for (const current of [
    null,
    { ...record, enabled: false },
    { ...record, duration: 30 },
    { ...record, expiresAt: '2027-01-01T12:40:00.000Z' },
  ]) {
    expect(maintenanceDeadline(current, unchanged, now)).toEqual({ conflict: true });
  }
  expect(maintenanceDeadline(record, { ...unchanged, retainExpiresAt: 'bad' }, now)).toEqual({
    conflict: true,
  });
});

test('manual-only remains manual; explicit new duration and legacy callers retain previous behavior', () => {
  const manual = { enabled: true, duration: null, expiresAt: null };
  expect(maintenanceDeadline(manual, { ...manual, retainExpiresAt: null }, now)).toEqual({
    expiresAt: null,
  });
  expect(maintenanceDeadline(record, { enabled: true, duration: 30 }, now)).toEqual({
    expiresAt: '2027-01-01T12:30:00.000Z',
  });
  expect(maintenanceDeadline(record, { enabled: true, duration: 60 }, now)).toEqual({
    expiresAt: '2027-01-01T13:00:00.000Z',
  });
  expect(maintenanceDeadline(record, { enabled: false, duration: 60 }, now)).toEqual({
    expiresAt: null,
  });
});

const { maintenanceSnapshot } = require('../../utils/maintenanceDeadline');
const { applyReviewedMaintenance } = require('../../services/adminMaintenanceReview.service');

const current = { ...record, message: 'Reviewed fixture', updatedAt: '2027-01-01T11:00:00.000Z' };
const review = maintenanceSnapshot(current);
const retained = {
  enabled: true,
  duration: 60,
  message: 'Notice-only fixture',
  reviewedMaintenance: review,
  retainExpiresAt: current.expiresAt,
};
const changed = {
  enabled: true,
  duration: 30,
  message: current.message,
  reviewedMaintenance: review,
};

test('new UI reviewed state prevents stale timer changes, including a notice or revision change', () => {
  expect(maintenanceDeadline(current, retained, now)).toEqual({ expiresAt: current.expiresAt });
  expect(maintenanceDeadline(current, changed, now)).toEqual({
    expiresAt: '2027-01-01T12:30:00.000Z',
  });
  for (const latest of [
    { ...current, enabled: false },
    { ...current, message: 'Another reviewed notice' },
    { ...current, updatedAt: '2027-01-01T11:30:00.000Z' },
    { ...current, expiresAt: '2027-01-01T12:40:00.000Z' },
  ]) {
    expect(maintenanceDeadline(latest, retained, now)).toEqual({ conflict: true });
    expect(maintenanceDeadline(latest, changed, now)).toEqual({ conflict: true });
  }
  expect(maintenanceDeadline(current, retained, Date.parse(current.expiresAt))).toEqual({
    conflict: true,
  });
  expect(maintenanceDeadline(current, { ...changed, duration: 60 }, now)).toEqual({
    conflict: true,
  });
});

test('malformed recorded or requested timers do not form confirmed reviewed state', () => {
  for (const invalid of [
    { ...current, enabled: 'false' },
    { ...current, duration: 'invalid' },
    { ...current, expiresAt: null },
    { ...current, expiresAt: '2027-02-30T12:00:00Z' },
    { ...current, updatedAt: 'invalid' },
  ]) {
    expect(maintenanceSnapshot(invalid)).toBeNull();
  }
  expect(maintenanceSnapshot({ ...current, duration: '60' })).toEqual(review);
  expect(
    maintenanceSnapshot({ ...current, expiresAt: '2027-01-01T13:20:00+01:00' }).expiresAt
  ).toBe('2027-01-01T13:20:00+01:00');
  expect(maintenanceDeadline(current, { ...changed, duration: 999 }, now)).toEqual({
    conflict: true,
  });
  expect(maintenanceDeadline(current, { ...changed, enabled: 'true' }, now)).toEqual({
    conflict: true,
  });
});

function mockReceiptDb(latest, resultTransform = data => data) {
  let locked = false;
  return {
    withTransaction: jest.fn(async (work, options) => {
      expect(options).toEqual({ requireRollback: true, lockCollections: ['settings'] });
      locked = true;
      try {
        return await work();
      } finally {
        locked = false;
      }
    }),
    read: jest.fn(async (collection, options) => {
      expect(locked).toBe(true);
      expect(collection).toBe('settings');
      expect(options).toEqual({ requireCurrent: true, throwOnError: true });
      return { maintenance: latest, unrelatedFixture: { keep: true } };
    }),
    writeAndVerify: jest.fn(async (collection, data) => {
      expect(locked).toBe(true);
      expect(collection).toBe('settings');
      expect(data.unrelatedFixture).toEqual({ keep: true });
      return resultTransform({ success: true, verified: true, data });
    }),
  };
}

test('reviewed-state transaction refuses stale mocked records without a write call', async () => {
  const db = mockReceiptDb({ ...current, enabled: false });
  await expect(
    applyReviewedMaintenance(db, changed, { email: 'fixture@example.invalid' }, () => now)
  ).resolves.toEqual({ conflict: true });
  expect(db.writeAndVerify).not.toHaveBeenCalled();
});

test('reviewed-state mocked receipt retains an absolute deadline and requires exact readback', async () => {
  const db = mockReceiptDb(current);
  const result = await applyReviewedMaintenance(
    db,
    retained,
    { email: 'fixture@example.invalid' },
    () => now
  );
  expect(result.maintenance).toMatchObject({
    enabled: true,
    message: retained.message,
    duration: 60,
    expiresAt: current.expiresAt,
  });
  expect(db.writeAndVerify).toHaveBeenCalledTimes(1);
  const wrong = mockReceiptDb(current, result => ({
    ...result,
    data: {
      ...result.data,
      maintenance: { ...result.data.maintenance, expiresAt: '2027-01-01T13:00:00Z' },
    },
  }));
  await expect(
    applyReviewedMaintenance(wrong, retained, { email: 'fixture@example.invalid' }, () => now)
  ).rejects.toThrow('could not be confirmed');
});

'use strict';

const mockRows = new Map();
let mockQueue = Promise.resolve();
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(async (_collection, filter) => structuredClone(mockRows.get(filter.id) || null)),
  find: jest.fn(async () => []),
  insertOne: jest.fn(async (_collection, row) => {
    mockRows.set(row.id, structuredClone(row));
    return row;
  }),
  updateOne: jest.fn(async (_collection, filter, update) => {
    if (mockRows.get(filter.id)?.revision !== filter.revision) {
      return false;
    }
    mockRows.set(filter.id, structuredClone(update.$set));
    return true;
  }),
  withTransaction: jest.fn(work => {
    const result = mockQueue.then(work);
    mockQueue = result.catch(() => {});
    return result;
  }),
}));
const db = require('../../db-unified');
const {
  runCampaign,
  getRun,
  latestRecurringRun,
  recurringRunProgress,
} = require('../../services/campaignRun.service');

const id = 'fixture-run';
const actor = 'fixture-admin';
const config = { audience: 'both', subject: 'Synthetic only' };
const people = Array.from({ length: 51 }, (_, i) => ({
  email: `fixture-${i}@example.invalid`,
  name: 'Fixture',
}));
const accepted = {
  provider: 'postmark',
  PostmarkMessageID: 'fixture-confirmed',
  emailLogId: 'fixture-log',
};
const collect = jest.fn(async () => people);
const dispatch = jest.fn(async () => accepted);
const run = (extra = {}) => runCampaign({ id, actor, config, collect, dispatch, ...extra });

beforeEach(() => {
  mockRows.clear();
  jest.clearAllMocks();
  collect.mockReset().mockResolvedValue(people);
  dispatch.mockReset().mockResolvedValue(accepted);
  db.find.mockReset().mockResolvedValue([]);
});

it('reuses the same original audience after a consent read interruption and never adds new recipients', async () => {
  collect
    .mockResolvedValueOnce(people)
    .mockResolvedValueOnce(people)
    .mockResolvedValueOnce(people)
    .mockRejectedValueOnce(new Error('Unavailable'));
  expect(await run()).toMatchObject({ accepted: 50, total: 51, pending: 1, complete: false });
  collect.mockResolvedValue([...people, { email: 'new@example.invalid' }]);
  expect(await run({ config: null })).toMatchObject({ accepted: 51, pending: 0, complete: true });
  expect(dispatch).toHaveBeenCalledTimes(51);
  expect(JSON.stringify(mockRows.get(id))).not.toContain('@example.invalid');
  expect(await getRun({ id, actor })).toMatchObject({ accepted: 51, complete: true });
});

it('never dispatches the same recipient twice when a confirmed claim loses settlement', async () => {
  db.updateOne
    .mockImplementationOnce(async (_collection, filter, update) => {
      mockRows.set(filter.id, structuredClone(update.$set));
      return true;
    })
    .mockResolvedValueOnce(false);
  await expect(run()).rejects.toThrow('Campaign progress could not be confirmed');
  expect(dispatch).toHaveBeenCalledTimes(50);
  expect(await getRun({ id, actor })).toMatchObject({
    unknown: 50,
    claimed: 50,
    pending: 1,
    complete: false,
  });
  expect(await run({ config: null })).toMatchObject({
    accepted: 1,
    unknown: 50,
    pending: 0,
    claimed: 50,
    complete: false,
  });
  expect(dispatch).toHaveBeenCalledTimes(51);
});

it('does not send if the claim is rejected; resumes only untouched recipients', async () => {
  db.updateOne.mockResolvedValueOnce(false);
  await expect(run()).rejects.toThrow('Campaign progress could not be confirmed');
  expect(dispatch).not.toHaveBeenCalled();
  expect(await getRun({ id, actor })).toMatchObject({ pending: 51, unknown: 0 });
  await run({ config: null });
  expect(dispatch).toHaveBeenCalledTimes(51);
});

it('concurrent same-reference requests claim each recipient only once', async () => {
  await Promise.all([run(), run()]);
  expect((await getRun({ id, actor })).accepted).toBe(51);
  expect(dispatch).toHaveBeenCalledTimes(51);
  await expect(run({ actor: 'different-fixture-admin' })).rejects.toMatchObject({ status: 409 });
  await expect(run({ config: { ...config, subject: 'Changed' } })).rejects.toMatchObject({
    status: 409,
  });
});

it('pausing a running recurring campaign stops new claims and does not mark untouched recipients failed', async () => {
  const shouldContinue = jest
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValue(false);
  expect(await run({ shouldContinue })).toMatchObject({
    accepted: 50,
    pending: 1,
    complete: false,
  });
  expect(dispatch).toHaveBeenCalledTimes(50);
  expect(await run({ shouldContinue })).toMatchObject({ accepted: 50, pending: 1 });
  expect(dispatch).toHaveBeenCalledTimes(50);
});

it('reconciles a lost settlement from the exact durable email evidence without resending', async () => {
  db.updateOne
    .mockImplementationOnce(async (_collection, filter, update) => {
      mockRows.set(filter.id, structuredClone(update.$set));
      return true;
    })
    .mockResolvedValueOnce(false);
  await expect(run()).rejects.toThrow('Campaign progress could not be confirmed');
  const tag = mockRows.get(id).recipients[0].attemptTag;
  db.find.mockResolvedValueOnce([
    {
      id: 'fixture-log',
      tags: [tag],
      provider: 'postmark',
      postmarkMessageId: 'fixture-evidence',
      status: 'delivered',
    },
  ]);
  const result = await run({ config: null });
  expect(result).toMatchObject({ accepted: 2, unknown: 49, pending: 0, claimed: 49 });
  expect(dispatch).toHaveBeenCalledTimes(51);
});

it('latest recurring summary exposes counts and date reference only, not draft or recipient claims', async () => {
  await run({ id: 'newsletter:2026-12-30', actor: 'newsletter-scheduler' });
  const shouldContinue = jest.fn().mockResolvedValue(false);
  await run({ id: 'newsletter:2026-12-31', actor: 'newsletter-scheduler', shouldContinue });
  db.find.mockResolvedValue([...mockRows.values()]);
  const latest = await latestRecurringRun();
  expect(latest).toMatchObject({ id: 'newsletter:2026-12-31', pending: 51, complete: false });
  expect(latest).not.toHaveProperty('config');
  expect(latest).not.toHaveProperty('recipients');
});

it('honours consent revoked while the durable claim was waiting on storage', async () => {
  collect.mockResolvedValueOnce(people).mockResolvedValueOnce(people).mockResolvedValue([]);
  const result = await run();
  expect(result).toMatchObject({ suppressed: 51, accepted: 0, pending: 0 });
  expect(dispatch).not.toHaveBeenCalled();
});

it('a failed post-claim consent recheck returns untouched claims to pending for safe resume', async () => {
  collect
    .mockResolvedValueOnce(people)
    .mockResolvedValueOnce(people)
    .mockRejectedValueOnce(new Error('Unavailable'));
  expect(await run()).toMatchObject({ pending: 51, accepted: 0, claimed: 0 });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await run({ config: null })).toMatchObject({ accepted: 51, pending: 0 });
  expect(dispatch).toHaveBeenCalledTimes(51);
});

it('a confirmed pause after claim but before handoff retains untouched recipients', async () => {
  const shouldContinue = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  expect(await run({ shouldContinue })).toMatchObject({ pending: 51, accepted: 0, claimed: 0 });
  expect(dispatch).not.toHaveBeenCalled();
});

it('reports earlier incomplete recurring summaries without returning drafts, recipients or changing records', async () => {
  await run({
    id: 'newsletter:2026-12-29',
    actor: 'newsletter-scheduler',
    shouldContinue: async () => false,
  });
  await run({ id: 'newsletter:2026-12-30', actor: 'newsletter-scheduler' });
  await run({ id: 'newsletter:2026-12-31', actor: 'newsletter-scheduler' });
  db.find.mockResolvedValue([...mockRows.values()]);
  db.updateOne.mockClear();
  const result = await recurringRunProgress();
  expect(result.latestRun.id).toBe('newsletter:2026-12-31');
  expect(result.priorIncompleteRuns).toHaveLength(1);
  expect(result.priorIncompleteRuns[0]).toMatchObject({ id: 'newsletter:2026-12-29', pending: 51 });
  expect(result.priorIncompleteRuns[0]).not.toHaveProperty('recipients');
  expect(result.priorIncompleteRuns[0]).not.toHaveProperty('config');
  expect(db.updateOne).not.toHaveBeenCalled();
});

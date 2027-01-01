'use strict';

const { createClosureBilling: makeBilling } = require('../../services/accountClosureBilling');

const CASES = 'account_closure_billing';
const owner = 'closing-user';
const sub = (id = 'sub-fixture') => ({
  id: `local/${id}`,
  userId: owner,
  stripeSubscriptionId: id,
  stripeCustomerId: 'customer-fixture',
  status: 'active',
  plan: 'pro',
});

// Exercise successful account removal between the durable journal and settlement.
function createClosureBilling(db, provider) {
  const service = makeBilling(db, provider);
  return {
    ...service,
    prepare: async id => {
      const handoff = await service.journal(id);
      await service.commitAccountRemoval(id, handoff, () => db.removeFixtureUser(id));
      return service.finish(handoff);
    },
  };
}

function useFixture(records = [sub()]) {
  const rows = {
    subscriptions: structuredClone(records),
    users: [{ id: owner, stripeCustomerId: 'customer-fixture' }],
    payments: [],
    [CASES]: [],
  };
  const match = (row, filter) =>
    Object.entries(filter).every(([k, value]) =>
      value && typeof value === 'object' && '$exists' in value
        ? (row[k] !== undefined) === value.$exists
        : row[k] === value
    );
  const db = {
    find: jest.fn(async (name, filter) =>
      rows[name].filter(r => match(r, filter)).map(r => ({ ...r }))
    ),
    findOne: jest.fn(async (name, filter) => rows[name].find(r => match(r, filter)) || null),
    findWithOptions: jest.fn(async (name, filter, { skip, limit }) =>
      rows[name].filter(r => match(r, filter)).slice(skip, skip + limit)
    ),
    insertIfAbsent: jest.fn(async (name, key, document) => {
      const found = rows[name].find(r => match(r, key));
      if (!found) {
        rows[name].push({ ...document });
      }
      return { inserted: !found, document: found || document };
    }),
    updateOne: jest.fn(async (name, filter, update) => {
      const row = rows[name].find(r => match(r, filter));
      if (row) {
        Object.assign(row, update.$set);
      }
      return Boolean(row);
    }),
  };
  db.withTransaction = jest.fn(work => work());
  db.removeFixtureUser = id => {
    rows.users = rows.users.filter(row => row.id !== id);
    return true;
  };
  let status = 'active';
  const remote = {
    customers: { retrieve: jest.fn(async id => ({ id, metadata: { userId: owner } })) },
    subscriptions: {
      retrieve: jest.fn(async id => ({ id, customer: 'customer-fixture', status })),
      cancel: jest.fn(async () => {
        status = 'canceled';
        return {};
      }),
    },
  };
  return {
    rows,
    db,
    remote,
    service: createClosureBilling(db, () => remote),
    setStatus: v => {
      status = v;
    },
  };
}

test('registers every provider reference before the first provider call; only confirmed contracts close', async () => {
  const f = useFixture([
    sub(),
    sub('sub-second'),
    { ...sub('foreign'), userId: 'another', stripeCustomerId: 'cus-second' },
  ]);
  f.remote.subscriptions.retrieve.mockImplementation(async id => {
    expect(f.rows[CASES]).toHaveLength(2);
    return {
      id,
      customer: 'customer-fixture',
      status: id === 'sub-second' ? 'incomplete_expired' : 'active',
    };
  });
  const r = await f.service.prepare(owner);
  expect(r).toEqual({ pending: 1, confirmed: 1, local: 0 });
  expect(f.rows.subscriptions.map(s => s.status)).toEqual([
    'active',
    'incomplete_expired',
    'active',
  ]);
  expect(f.remote.subscriptions.cancel.mock.calls).toEqual([['sub-fixture']]);
  expect(f.rows[CASES].find(x => x.providerStatus)?.providerStatus).toBe('incomplete_expired');
});

test('provider downtime is durably pending; retry after account deletion reads provider, never cancels again', async () => {
  const f = useFixture();
  f.remote.subscriptions.cancel.mockImplementationOnce(async () => {
    f.setStatus('canceled');
    throw new Error('fixture timeout');
  });
  expect(await f.service.prepare(owner)).toEqual({ pending: 1, confirmed: 0, local: 0 });
  const { cases } = await f.service.list();
  expect(cases[0]).toMatchObject({ reason: 'provider_unavailable', state: 'pending' });
  expect(Object.keys(cases[0])).not.toEqual(expect.arrayContaining(['email', 'userId']));
  expect(f.rows.subscriptions[0].status).toBe('active');
  f.rows.users.length = 0;
  const next = createClosureBilling(f.db, () => f.remote);
  expect(await next.recheck(cases[0].id)).toMatchObject({
    state: 'confirmed',
    providerStatus: 'canceled',
  });
  const reads = f.remote.subscriptions.retrieve.mock.calls.length;
  await next.recheck(cases[0].id);
  expect(f.remote.subscriptions.retrieve).toHaveBeenCalledTimes(reads);
  expect(f.remote.subscriptions.cancel).toHaveBeenCalledTimes(1);
  expect(f.rows.subscriptions[0]).toMatchObject({ status: 'canceled', plan: 'free' });
  expect(await next.list()).toEqual({ cases: [], more: false });
});

test('does not acknowledge a recheck if its pending observation did not persist', async () => {
  const f = useFixture();
  const offline = createClosureBilling(f.db, () => null);
  await offline.prepare(owner);
  const caseId = f.rows[CASES][0].id;
  const before = f.rows[CASES][0].checkedAt;
  f.db.updateOne.mockResolvedValueOnce(false);
  await expect(f.service.recheck(caseId)).rejects.toMatchObject({
    code: 'BILLING_RECONCILIATION_UNAVAILABLE',
  });
  expect(f.rows[CASES][0].checkedAt).toBe(before);
  expect(f.remote.subscriptions.cancel).not.toHaveBeenCalled();
  const result = await f.service.recheck(caseId);
  expect(result).toMatchObject({ id: caseId, state: 'pending', reason: 'provider_still_open' });
  expect(Date.parse(result.checkedAt)).toBeGreaterThan(Date.parse(before));
  expect(f.remote.subscriptions.cancel).not.toHaveBeenCalled();
});

test('no provider cannot become canceled; duplicate/parallel registrations leave one resolvable case', async () => {
  const f = useFixture();
  const offline = createClosureBilling(f.db, () => null);
  const outcomes = await Promise.all([offline.prepare(owner), offline.prepare(owner)]);
  expect(outcomes.every(r => r.pending === 1 && r.confirmed === 0)).toBe(true);
  expect(f.rows[CASES]).toHaveLength(1);
  const [row] = f.rows[CASES];
  expect(await f.service.recheck(row.id)).toMatchObject({
    reason: 'provider_still_open',
    state: 'pending',
  });
  expect(f.remote.subscriptions.cancel).not.toHaveBeenCalled();
  expect(f.rows.subscriptions[0].status).toBe('active');
});

test.each([
  'customer-owner',
  'customer-reference',
  'subscription-owner',
  'subscription-reference',
  'local-owner',
  'duplicate',
  'missing-customer',
  'fresh-wrong',
])('rejects inconsistent %s evidence without finalising the original contract', async kind => {
  const f = useFixture();
  if (kind === 'customer-owner') {
    f.remote.customers.retrieve.mockResolvedValue({
      id: 'customer-fixture',
      metadata: { userId: 'other' },
    });
  }
  if (kind === 'customer-reference') {
    f.remote.customers.retrieve.mockResolvedValue({ id: 'another', metadata: { userId: owner } });
  }
  if (kind === 'subscription-owner') {
    f.remote.subscriptions.retrieve.mockResolvedValue({
      id: 'sub-fixture',
      customer: 'customer-fixture',
      metadata: { userId: 'other' },
      status: 'canceled',
    });
  }
  if (kind === 'subscription-reference') {
    f.remote.subscriptions.retrieve.mockResolvedValue({
      id: 'another',
      customer: 'customer-fixture',
      status: 'canceled',
    });
  }
  if (kind === 'local-owner') {
    f.rows.payments.push({ userId: 'another', stripeCustomerId: 'customer-fixture' });
  }
  if (kind === 'duplicate') {
    f.rows.subscriptions.push({ ...sub(), id: 'another-id', userId: 'other' });
  }
  if (kind === 'missing-customer') {
    delete f.rows.subscriptions[0].stripeCustomerId;
  }
  if (kind === 'fresh-wrong') {
    f.remote.subscriptions.retrieve
      .mockResolvedValueOnce({ id: 'sub-fixture', customer: 'customer-fixture', status: 'active' })
      .mockResolvedValueOnce({ id: 'another', customer: 'customer-fixture', status: 'canceled' });
  }
  expect((await f.service.prepare(owner)).pending).toBe(1);
  expect(f.rows.subscriptions[0].status).toBe('active');
  expect(f.remote.subscriptions.cancel).toHaveBeenCalledTimes(kind === 'fresh-wrong' ? 1 : 0);
});

test('an unreadable inventory or failed journal write prevents any external call or local close', async () => {
  for (const failure of ['find', 'insertIfAbsent']) {
    const f = useFixture([sub(), sub('sub-two')]);
    f.db[failure].mockRejectedValueOnce(new Error('internal operational details'));
    await expect(f.service.prepare(owner)).rejects.toMatchObject({
      status: 503,
      code: 'BILLING_RECONCILIATION_UNAVAILABLE',
    });
    expect(f.remote.customers.retrieve).not.toHaveBeenCalled();
    expect(f.db.updateOne).not.toHaveBeenCalled();
  }
});

test('operator verifies a previously closed provider contract even if no local user survives', async () => {
  const f = useFixture();
  await createClosureBilling(f.db, () => null).prepare(owner);
  f.rows.users.length = 0;
  f.setStatus('canceled');
  const done = await f.service.recheck(f.rows[CASES][0].id);
  expect(done.providerStatus).toBe('canceled');
  expect(f.remote.subscriptions.cancel).not.toHaveBeenCalled();
  expect(f.rows[CASES][0]).not.toHaveProperty('email');
});

test('one cannot accidentally close a newly linked local manual entitlement', async () => {
  const f = useFixture([{ id: 'manual', userId: owner, plan: 'pro', status: 'active' }]);
  const impl = f.db.find.getMockImplementation();
  f.db.find.mockImplementationOnce(async (...args) => {
    const snapshot = await impl(...args);
    Object.assign(f.rows.subscriptions[0], { stripeSubscriptionId: 'sub-new' });
    return snapshot;
  });
  await expect(f.service.prepare(owner)).rejects.toMatchObject({
    code: 'BILLING_RECONCILIATION_UNAVAILABLE',
  });
  expect(f.rows.subscriptions[0].status).toBe('active');
  expect(f.remote.customers.retrieve).not.toHaveBeenCalled();
});

test('local grants require no provider, and a masked database failure never reads as an empty owner queue', async () => {
  const f = useFixture([
    { id: 'manual', userId: owner, plan: 'pro', status: 'active', stripeSubscriptionId: null },
  ]);
  expect(await f.service.prepare(owner)).toEqual({ pending: 0, confirmed: 0, local: 1 });
  expect(f.rows.subscriptions[0].status).toBe('canceled');
  expect(f.remote.customers.retrieve).not.toHaveBeenCalled();
  f.db.findWithOptions.mockRejectedValueOnce(new Error('offline'));
  await expect(f.service.list()).rejects.toThrow('offline');
});

test('an active provider only receives one cancellation across concurrent account closure requests', async () => {
  const f = useFixture();
  const batch = await Promise.all([f.service.prepare(owner), f.service.prepare(owner)]);
  expect(f.remote.subscriptions.cancel).toHaveBeenCalledTimes(1);
  expect(f.rows[CASES]).toHaveLength(1);
  expect(f.rows[CASES][0].state).toBe('confirmed');
  expect(batch.some(result => result.confirmed === 1)).toBe(true);
  expect((await f.service.list()).cases).toHaveLength(0);
});

test('malformed stored provider references cause a safe status, never a cancellation', async () => {
  const f = useFixture([{ ...sub(), stripeCustomerId: ['malformed'] }]);
  await expect(f.service.prepare(owner)).rejects.toMatchObject({
    code: 'BILLING_RECONCILIATION_UNAVAILABLE',
    status: 503,
  });
  expect(f.db.insertIfAbsent).not.toHaveBeenCalled();
  expect(f.remote.customers.retrieve).not.toHaveBeenCalled();
});

test('failed removal retains both manual Pro and paid Pro, including the one provider attempt', async () => {
  const f = useFixture([sub(), { id: 'manual', userId: owner, plan: 'pro', status: 'active' }]);
  const staged = await f.service.journal(owner);
  await expect(f.service.commitAccountRemoval(owner, staged, async () => false)).rejects.toThrow(
    'Failed to delete user'
  );
  expect(f.rows.users[0].id).toBe(owner);
  expect(f.rows.subscriptions.map(({ plan, status }) => [plan, status])).toEqual([
    ['pro', 'active'],
    ['pro', 'active'],
  ]);
  expect((await f.service.finish(staged)).pending).toBe(1);
  expect(await f.service.recheck(f.rows[CASES][0].id)).toMatchObject({
    reason: 'awaiting_local_closure',
  });
  expect(f.remote.customers.retrieve).not.toHaveBeenCalled();
  expect(f.rows[CASES][0].cancellationDispatched).toBe(false);
  const retry = await f.service.journal(owner);
  await f.service.commitAccountRemoval(owner, retry, () => f.db.removeFixtureUser(owner));
  expect(await f.service.finish(retry)).toMatchObject({ confirmed: 1, local: 1 });
  expect(f.rows.subscriptions[1]).toMatchObject({ plan: 'free', status: 'canceled' });
  expect(f.remote.subscriptions.cancel).toHaveBeenCalledTimes(1);
  expect(f.rows[CASES]).toHaveLength(1);
});

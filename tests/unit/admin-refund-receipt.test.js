'use strict';

const { runAdminRefund } = require('../../services/adminRefundReceipt.service');
const { buildPaymentsView } = require('../../services/adminPaymentsView');

const requestId = '44444444-4444-4444-8444-444444444444';
const otherId = '55555555-5555-4555-8555-555555555555';

function fixture(status = 'succeeded') {
  const payment = {
    id: 'fixture-payment',
    stripePaymentId: 'pi_fixture',
    stripeCustomerId: 'cus_fixture',
    currency: 'gbp',
    status: 'succeeded',
    amount: 100,
    metadata: {},
    createdAt: '2026-09-01T00:00:00Z',
  };
  let writeCount = 0,
    failWrite = 0;
  let refund;
  const movements = new Map();
  const auditRows = [];
  let clock = Date.UTC(2026, 9, 15);
  const db = {
    withTransaction: jest.fn(async (callback, options) => {
      expect(options.requireRollback).toBe(true);
      expect(options.lockCollections).toContain('payments');
      const snapshot = structuredClone(payment);
      const auditSnapshot = auditRows.length;
      try {
        return await callback();
      } catch (error) {
        for (const key of Object.keys(payment)) {
          delete payment[key];
        }
        Object.assign(payment, snapshot);
        auditRows.length = auditSnapshot;
        throw error;
      }
    }),
    insertOne: jest.fn(async (collection, document) => {
      expect(collection).toBe('audit_logs');
      auditRows.push(structuredClone(document));
      return document;
    }),
    findOne: jest.fn(async () => structuredClone(payment)),
    updateOne: jest.fn(async (_col, _filter, patch) => {
      writeCount++;
      if (writeCount === failWrite) {
        return false;
      }
      Object.assign(payment, structuredClone(patch.$set));
      return true;
    }),
  };
  const charge = {
    id: 'ch_fixture',
    payment_intent: 'pi_fixture',
    customer: 'cus_fixture',
    currency: 'gbp',
    amount_captured: 10000,
  };
  const provider = {
    paymentIntents: {
      retrieve: jest.fn(async () => ({
        id: 'pi_fixture',
        customer: 'cus_fixture',
        currency: 'gbp',
        status: 'succeeded',
      })),
    },
    refunds: {
      create: jest.fn(async (args, options) => {
        expect(
          payment.adminRefundOperations.some(
            row => row.key === args.metadata.nowtradesRefundOperation
          )
        ).toBe(true);
        expect(options.idempotencyKey).toMatch(/^nowtrades-admin-refund-/);
        if (movements.has(options.idempotencyKey)) {
          return { ...movements.get(options.idempotencyKey) };
        }
        refund = {
          id: movements.size === 0 ? 're_fixture' : `re_fixture_${movements.size + 1}`,
          payment_intent: args.payment_intent,
          charge: charge.id,
          currency: 'gbp',
          amount: args.amount || 10000,
          status,
          created: Math.floor(clock / 1000),
          metadata: args.metadata,
        };
        movements.set(options.idempotencyKey, refund);
        return { ...refund };
      }),
      retrieve: jest.fn(async () => ({ ...refund })),
      list: jest.fn(async () => ({
        data: [...movements.values()].map(item => ({ ...item })),
        has_more: false,
      })),
    },
    charges: { retrieve: jest.fn(async () => charge) },
  };
  const run = (fields = {}) =>
    runAdminRefund({
      db,
      provider,
      paymentId: 'fixture-payment',
      actorId: 'fixture-admin',
      actorEmail: 'fixture-admin@example.invalid',
      requestId,
      now: () => clock,
      amount: 25,
      ...fields,
    });
  return {
    db,
    provider,
    run,
    payment: () => payment,
    failAt: count => {
      failWrite = count;
    },
    refund: () => refund,
    movements,
    auditRows,
    setClock: value => {
      clock = value;
    },
  };
}

test.each(['pending', 'requires_action', 'failed', 'canceled'])(
  'records %s without calling completed-refund accounting',
  async status => {
    const f = fixture(status);
    const receipt = await f.run();
    expect(receipt).toMatchObject({
      status,
      providerRefundId: 're_fixture',
      confirmedAmountMinor: 2500,
      actorId: 'fixture-admin',
    });
    expect(f.payment().status).toBe('succeeded');
    expect(f.payment().metadata.refundAmount).toBeUndefined();
    expect(f.provider.refunds.list).not.toHaveBeenCalled();
    const view = buildPaymentsView({
      payments: [f.payment()],
      users: [],
      invoices: [],
      subscriptions: [],
    });
    expect(view.items[0]).toMatchObject({
      statusGroup: 'paid',
      refundOperationStatus: status,
      refundedAmount: 0,
    });
  }
);

test('only succeeded partial refund is reflected in the confirmed amount, and exact replay does not move money', async () => {
  const f = fixture();
  const receipt = await f.run();
  expect(receipt.status).toBe('succeeded');
  expect(f.payment()).toMatchObject({
    status: 'partially_refunded',
    metadata: { refundAmount: 25 },
  });
  expect(await f.run()).toEqual(receipt);
  expect(f.auditRows).toHaveLength(1);
  expect(f.auditRows[0]).toMatchObject({
    adminId: 'fixture-admin',
    adminEmail: 'fixture-admin@example.invalid',
    action: 'payment_refunded',
    targetType: 'payment',
    targetId: 'fixture-payment',
    details: { status: 'succeeded', amount: 25, currency: 'gbp', reason: 'requested_by_customer' },
  });
  expect(f.db.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
    requireRollback: true,
    lockCollections: ['audit_logs', 'payments'],
  });
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  await expect(f.run({ amount: 26 })).rejects.toMatchObject({ status: 409 });
  await expect(f.run({ actorId: 'another-admin' })).rejects.toMatchObject({ status: 409 });
});

test('two separate provider-confirmed partial refunds keep their original months and audit actors', async () => {
  const f = fixture();
  const first = await f.run({ amount: 25 });
  f.setClock(Date.UTC(2026, 10, 4));
  const second = await f.run({
    requestId: otherId,
    amount: 30,
    actorId: 'another-admin',
    actorEmail: 'another@example.invalid',
  });
  expect(f.payment().metadata.refundHistory).toEqual([
    { fromMinor: 0, toMinor: 2500, date: '2026-10-15T00:00:00.000Z' },
    { fromMinor: 2500, toMinor: 5500, date: '2026-11-04T00:00:00.000Z' },
  ]);
  const view = buildPaymentsView({
    payments: [f.payment()],
    users: [],
    invoices: [],
    subscriptions: [],
    now: new Date('2026-11-05T00:00:00Z'),
  });
  expect(view.summary).toMatchObject({
    totalRevenue: 45,
    refundedTotal: 55,
    undatedRefundTotal: 0,
    monthRevenue: -30,
    revenueByMonth: { '2026-09': 100, '2026-10': -25, '2026-11': -30 },
  });
  expect(await f.run({ amount: 25 })).toEqual(first);
  expect(await f.run({ requestId: otherId, amount: 30, actorId: 'another-admin' })).toEqual(second);
  expect(f.auditRows.map(row => [row.adminId, row.details.amount])).toEqual([
    ['fixture-admin', 25],
    ['another-admin', 30],
  ]);
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(2);
});

test('an unconfirmed audit write rolls back accounting and keeps the original provider receipt reconcilable', async () => {
  const f = fixture();
  f.db.insertOne.mockResolvedValueOnce(null);
  await expect(f.run()).rejects.toMatchObject({ status: 503 });
  expect(f.payment()).toMatchObject({
    status: 'succeeded',
    adminRefundOperations: [{ status: 'reconciling', providerRefundId: 're_fixture' }],
  });
  expect(f.payment().metadata.refundAmount).toBeUndefined();
  expect(f.auditRows).toHaveLength(0);
  expect((await f.run()).status).toBe('succeeded');
  expect(f.auditRows).toHaveLength(1);
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  'durable first provider-success month survives later accounting retry (legacy receipt %s)',
  async legacyReceipt => {
    const f = fixture();
    f.setClock(Date.UTC(2026, 9, 31, 23));
    f.db.insertOne.mockResolvedValueOnce(null);
    await expect(f.run()).rejects.toMatchObject({ status: 503 });
    const receipt = f.payment().adminRefundOperations[0];
    expect(receipt).toMatchObject({
      status: 'reconciling',
      providerStatus: 'succeeded',
      checkedAt: '2026-10-31T23:00:00.000Z',
      providerSucceededObservedAt: '2026-10-31T23:00:00.000Z',
    });
    if (legacyReceipt) {
      delete receipt.providerSucceededObservedAt;
    }
    f.setClock(Date.UTC(2026, 10, 1, 1));
    const settled = await f.run();
    expect(settled).toMatchObject({
      status: 'succeeded',
      checkedAt: '2026-11-01T01:00:00.000Z',
      providerSucceededObservedAt: '2026-10-31T23:00:00.000Z',
    });
    const view = buildPaymentsView({
      payments: [f.payment()],
      users: [],
      invoices: [],
      subscriptions: [],
      now: new Date('2026-11-01T01:00:00Z'),
    });
    expect(view.summary).toMatchObject({
      totalRevenue: 75,
      undatedRefundTotal: 0,
      monthRevenue: 0,
      revenueByMonth: { '2026-09': 100, '2026-10': -25 },
    });
    expect(f.auditRows).toHaveLength(1);
    expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
    expect(f.provider.refunds.retrieve).toHaveBeenCalledTimes(1);
  }
);

test('full confirmed refund is not marked until charge aggregate confirms it', async () => {
  const f = fixture();
  await f.run({ amount: null });
  expect(f.payment()).toMatchObject({ status: 'refunded', metadata: { refundAmount: 100 } });
});

test('failed reservation prevents provider movement', async () => {
  const f = fixture();
  f.failAt(1);
  await expect(f.run()).rejects.toMatchObject({ status: 503 });
  expect(f.provider.refunds.create).not.toHaveBeenCalled();
  expect(f.payment().adminRefundOperations).toBeUndefined();
});

test('receipt write failure leaves a durable unresolved request; same key retries, replacement blocked', async () => {
  const f = fixture();
  f.failAt(2);
  await expect(f.run()).rejects.toMatchObject({ status: 503 });
  expect(f.payment().adminRefundOperations[0].status).toBe('requested');
  await expect(f.run({ requestId: otherId })).rejects.toMatchObject({ status: 409 });
  await f.run();
  const calls = f.provider.refunds.create.mock.calls;
  expect(calls[0][1]).toEqual(calls[1][1]);
  expect(f.movements.size).toBe(1);
  expect(f.payment().metadata.refundAmount).toBe(25);
});

test('failed reconciliation retains provider reference; retry retrieves and never recreates', async () => {
  const f = fixture();
  f.failAt(3);
  await expect(f.run()).rejects.toMatchObject({ status: 503 });
  expect(f.payment().adminRefundOperations[0]).toMatchObject({
    status: 'reconciling',
    providerRefundId: 're_fixture',
  });
  await f.run();
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  expect(f.provider.refunds.retrieve).toHaveBeenCalledWith('re_fixture');
  expect(f.payment().status).toBe('partially_refunded');
});

test('contradictory legacy refund totals leave the provider receipt unresolved with no completed audit', async () => {
  const f = fixture();
  Object.assign(f.payment(), {
    status: 'partially_refunded',
    metadata: { refundAmount: 90, providerChargeId: 'ch_fixture' },
  });
  await expect(f.run()).rejects.toMatchObject({
    status: 503,
    message: expect.stringContaining('totals conflict'),
  });
  expect(f.payment()).toMatchObject({
    status: 'partially_refunded',
    metadata: { refundAmount: 90 },
    adminRefundOperations: [{ status: 'reconciling', providerRefundId: 're_fixture', requestId }],
  });
  expect(
    buildPaymentsView({ payments: [f.payment()], users: [], invoices: [], subscriptions: [] })
      .items[0]
  ).toMatchObject({ refundOperationStatus: 'reconciling' });
  expect(f.auditRows).toHaveLength(0);
  await expect(f.run({ requestId: otherId })).rejects.toMatchObject({ status: 409 });
  await expect(f.run()).rejects.toMatchObject({ status: 503 });
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  expect(f.provider.refunds.retrieve).toHaveBeenCalledWith('re_fixture');
  expect(f.auditRows).toHaveLength(0);
  // A separate, verified ledger reconciliation may subsequently correct the
  // stale cumulative number. Reuse this original provider reference.
  f.payment().metadata.refundAmount = 25;
  const settled = await f.run();
  expect(settled.status).toBe('succeeded');
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  expect(f.auditRows).toHaveLength(1);
});

test('pending status can later settle on retrieval, without another refund creation', async () => {
  const f = fixture('pending');
  await f.run();
  f.refund().status = 'succeeded';
  await f.run();
  expect(f.payment().metadata.refundAmount).toBe(25);
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
});

test('a pending refund confirmed in a later month stays undated without actual dated settlement evidence', async () => {
  const f = fixture('pending');
  f.setClock(Date.UTC(2026, 9, 31, 23));
  await f.run();
  f.setClock(Date.UTC(2026, 10, 1, 1));
  f.refund().status = 'succeeded';
  await f.run();
  expect(f.payment().metadata.refundHistory).toEqual([]);
  const view = buildPaymentsView({
    payments: [f.payment()],
    users: [],
    invoices: [],
    subscriptions: [],
    now: new Date('2026-11-02T00:00:00Z'),
  });
  expect(view.summary).toMatchObject({
    totalRevenue: 75,
    refundedTotal: 25,
    undatedRefundTotal: 25,
    monthRevenue: 0,
  });
});

test('expired unresolved key cannot issue a replacement refund', async () => {
  const f = fixture();
  f.failAt(2);
  const instant = Date.UTC(2026, 0, 1);
  await expect(f.run({ now: () => instant })).rejects.toMatchObject({ status: 503 });
  await expect(f.run({ now: () => instant + 13 * 3600000 })).rejects.toMatchObject({ status: 409 });
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
});

test.each([0, -1, 0.001, 1.111, Infinity, '25'])(
  'rejects invalid amount before any reservation (%p)',
  async amount => {
    const f = fixture();
    await expect(f.run({ amount })).rejects.toMatchObject({ status: 400 });
    expect(f.db.updateOne).not.toHaveBeenCalled();
  }
);

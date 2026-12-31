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
  };
  let writeCount = 0,
    failWrite = 0;
  let refund;
  const movements = new Map();
  const db = {
    withTransaction: jest.fn(async (callback, options) => {
      expect(options.requireRollback).toBe(true);
      expect(options.lockCollections).toEqual(['payments']);
      return callback();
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
        expect(payment.adminRefundOperations).toHaveLength(1);
        expect(options.idempotencyKey).toMatch(/^nowtrades-admin-refund-/);
        if (movements.has(options.idempotencyKey)) {
          return { ...movements.get(options.idempotencyKey) };
        }
        refund = {
          id: 're_fixture',
          payment_intent: args.payment_intent,
          charge: charge.id,
          currency: 'gbp',
          amount: args.amount || 10000,
          status,
          metadata: args.metadata,
        };
        movements.set(options.idempotencyKey, refund);
        return { ...refund };
      }),
      retrieve: jest.fn(async () => ({ ...refund })),
      list: jest.fn(async () => ({ data: [{ ...refund }], has_more: false })),
    },
    charges: { retrieve: jest.fn(async () => charge) },
  };
  const run = (fields = {}) =>
    runAdminRefund({
      db,
      provider,
      paymentId: 'fixture-payment',
      actorId: 'fixture-admin',
      requestId,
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
  const onSettled = jest.fn();
  const receipt = await f.run({ onSettled });
  expect(receipt.status).toBe('succeeded');
  expect(f.payment()).toMatchObject({
    status: 'partially_refunded',
    metadata: { refundAmount: 25 },
  });
  expect(await f.run({ onSettled })).toEqual(receipt);
  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  await expect(f.run({ amount: 26 })).rejects.toMatchObject({ status: 409 });
  await expect(f.run({ actorId: 'another-admin' })).rejects.toMatchObject({ status: 409 });
});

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
  const onSettled = jest.fn();
  await expect(f.run({ onSettled })).rejects.toMatchObject({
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
  expect(onSettled).not.toHaveBeenCalled();
  await expect(f.run({ requestId: otherId, onSettled })).rejects.toMatchObject({ status: 409 });
  await expect(f.run({ onSettled })).rejects.toMatchObject({ status: 503 });
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  expect(f.provider.refunds.retrieve).toHaveBeenCalledWith('re_fixture');
  expect(onSettled).not.toHaveBeenCalled();
  // A separate, verified ledger reconciliation may subsequently correct the
  // stale cumulative number. Reuse this original provider reference.
  f.payment().metadata.refundAmount = 25;
  const settled = await f.run({ onSettled });
  expect(settled.status).toBe('succeeded');
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
  expect(onSettled).toHaveBeenCalledTimes(1);
});

test('pending status can later settle on retrieval, without another refund creation', async () => {
  const f = fixture('pending');
  await f.run();
  f.refund().status = 'succeeded';
  await f.run();
  expect(f.payment().metadata.refundAmount).toBe(25);
  expect(f.provider.refunds.create).toHaveBeenCalledTimes(1);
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

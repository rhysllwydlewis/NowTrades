'use strict';

const assert = require('node:assert/strict');
const {
  createCheckoutIntentService,
  recordCheckoutPayment,
} = require('../../services/subscriptionCheckoutIntent');
const copy = value => structuredClone(value);
const terminal = new Set(['canceled', 'incomplete_expired']);
const person = id => ({ id, email: `${id}@example.invalid`, name: 'Synthetic person' });
const pro = { planId: 'pro', billingInterval: 'month', priceId: 'price_pro' };
const plus = { planId: 'pro_plus', billingInterval: 'year', priceId: 'price_plus' };
const deferred = () => {
  let release;
  const wait = new Promise(r => (release = r));
  return { wait, release };
};
const expectCode = async (promise, code) => assert.rejects(promise, error => error.code === code);
function fixture(dbOverride = null) {
  const slots = new Map(),
    customers = new Map(),
    sessionRows = new Map(),
    remoteSubs = new Map(),
    idempotency = new Map(),
    customerIds = new Map();
  let backend = 'mongodb',
    time = 1798416000000,
    seq = 0,
    failure = null,
    creationGate = null;
  const calls = [],
    userRows = [person('u1'), person('u2')],
    paymentRows = [],
    localRecords = [];
  const db = {
    initializeDatabase: async () => backend,
    getDatabaseType: () => backend,
    getDatabaseStatus: () => ({ connected: true }),
    findOne: async (_collection, filter) => copy(slots.get(filter._id)),
    insertIfAbsent: async (_collection, filter, record) => {
      if (slots.has(filter._id)) {
        return { inserted: false, document: copy(slots.get(filter._id)) };
      }
      slots.set(record._id, copy(record));
      return { inserted: true, document: copy(record) };
    },
    updateOne: async (_collection, filter, change) => {
      const current = slots.get(filter._id);
      if (!current || Object.entries(filter).some(([key, v]) => current[key] !== v)) {
        return false;
      }
      slots.set(filter._id, { ...current, ...copy(change.$set) });
      return true;
    },
    find: async (collection, filter) =>
      copy(
        (
          { users: userRows, payments: paymentRows, subscriptions: localRecords }[collection] || []
        ).filter(row => Object.entries(filter).every(([key, value]) => row[key] === value))
      ),
  };
  const options = {
    db: dbOverride || db,
    readSubscriptionRecords: async id => copy(localRecords.filter(row => row.userId === id)),
    findConflict: records =>
      records.find(row => row.stripeSubscriptionId && !terminal.has(row.status)),
    now: () => time,
    uuid: () => `attempt-${++seq}`,
  };
  const service = createCheckoutIntentService(options);
  const secondService = createCheckoutIntentService(options);
  function selectSession(id) {
    const row = sessionRows.get(id);
    if (!row) {
      throw Error('Missing provider session');
    }
    return copy(row);
  }
  function createFixtureSession({
    customer,
    userId,
    selection = pro,
    attemptId,
    id = `legacy-${++seq}`,
  }) {
    const record = {
      id,
      customer,
      mode: 'subscription',
      status: 'open',
      url: `https://checkout.stripe.com/c/pay/${id}`,
      client_reference_id: userId,
      metadata: {
        userId,
        planId: selection.planId,
        billingInterval: selection.billingInterval,
        ...(attemptId ? { checkoutIntentId: attemptId } : {}),
      },
      line_items: { has_more: false, data: [{ quantity: 1, price: { id: selection.priceId } }] },
      created: Math.floor(time / 1000),
      subscription: null,
    };
    sessionRows.set(id, record);
    return record;
  }
  const stripe = {
    customers: {
      retrieve: async id => copy(customers.get(id)),
      create: async (params, opts) => {
        const existing = customerIds.get(opts.idempotencyKey);
        if (existing) {
          assert.deepEqual(existing.params, params);
          return copy(customers.get(existing.id));
        }
        const id = `cus_${++seq}`;
        customerIds.set(opts.idempotencyKey, { id, params: copy(params) });
        customers.set(id, { id, metadata: copy(params.metadata) });
        return copy(customers.get(id));
      },
    },
    subscriptions: {
      list: async ({ customer }) => ({
        data: copy([...remoteSubs.values()].filter(row => row.customer === customer)),
        has_more: false,
      }),
      retrieve: async id => copy(remoteSubs.get(id)),
    },
    checkout: {
      sessions: {
        list: async ({ customer, status, created }) => ({
          data: copy(
            [...sessionRows.values()].filter(
              s =>
                s.customer === customer &&
                (!status || s.status === status) &&
                (!created || s.created >= created.gte)
            )
          ),
          has_more: false,
        }),
        retrieve: async id => selectSession(id),
        create: async (config, opts) => {
          calls.push({ config: copy(config), key: opts.idempotencyKey });
          const previous = idempotency.get(opts.idempotencyKey);
          if (previous) {
            assert.deepEqual(previous.config, config);
            return copy(previous.response);
          }
          if (failure === 'before') {
            throw Error('provider connection lost before acknowledgement');
          }
          const row = createFixtureSession({
            customer: config.customer,
            userId: config.metadata.userId,
            selection: {
              planId: config.metadata.planId,
              billingInterval: config.metadata.billingInterval,
              priceId: config.line_items[0].price,
            },
            attemptId: config.metadata.checkoutIntentId,
            id: `cs_${++seq}`,
          });
          idempotency.set(opts.idempotencyKey, { config: copy(config), response: copy(row) });
          if (failure === 'after') {
            failure = null;
            throw Error('provider connection lost after creation');
          }
          if (creationGate) {
            await creationGate.wait;
          }
          return copy(row);
        },
        expire: async id => {
          const row = sessionRows.get(id);
          assert.equal(row.status, 'open');
          row.status = 'expired';
          row.url = null;
          return copy(row);
        },
      },
    },
  };
  function config(user, selection, customerId) {
    const metadata = {
      userId: user.id,
      planId: selection.planId,
      billingInterval: selection.billingInterval,
    };
    return {
      mode: 'subscription',
      customer: customerId,
      client_reference_id: user.id,
      line_items: [{ price: selection.priceId, quantity: 1 }],
      metadata,
      subscription_data: { metadata },
      success_url: 'https://nowtrades.test/supplier/subscription?billing=success',
      cancel_url: 'https://nowtrades.test/supplier/subscription?billing=cancelled',
    };
  }
  function start(user = person('u1'), selection = pro, buildOverride, instance = service) {
    return instance.createOrResume({
      user,
      selection,
      stripe,
      buildConfig: buildOverride || (async customerId => config(user, selection, customerId)),
    });
  }
  async function cancel(userId = 'u1') {
    const status = await service.summary(userId);
    return service.cancel({ userId, attemptId: status.attemptId, stripe });
  }
  function existingCustomer(user) {
    const id = `cus_legacy_${user.id}`;
    customers.set(id, { id, metadata: { userId: user.id } });
    paymentRows.push({ userId: user.id, stripeCustomerId: id });
    return id;
  }
  function complete(sessionId, status = 'active') {
    const row = sessionRows.get(sessionId);
    row.status = 'complete';
    row.url = null;
    row.subscription = `sub_${++seq}`;
    remoteSubs.set(row.subscription, {
      id: row.subscription,
      customer: row.customer,
      status,
      metadata: { userId: row.metadata.userId },
    });
    return row.subscription;
  }
  return {
    service,
    secondService,
    stripe,
    start,
    cancel,
    sessionRows,
    slots,
    calls,
    customers,
    remoteSubs,
    localRecords,
    userRows,
    existingCustomer,
    createFixtureSession,
    complete,
    setFailure: value => (failure = value),
    setGate: value => (creationGate = value),
    advance: ms => (time += ms),
    disableStorage: () => (backend = 'local'),
  };
}
async function run() {
  const results = {};
  {
    const f = fixture();
    const responses = await Promise.allSettled([
      f.start(person('u1'), pro),
      f.start(person('u1'), plus),
    ]);
    assert.equal(responses.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(responses.find(r => r.status === 'rejected').reason.code, 'CHECKOUT_IN_PROGRESS');
    assert.equal(f.sessionRows.size, 1);
    results.competingPlans = true;
  }
  {
    const f = fixture();
    const [a, b] = await Promise.all([f.start(), f.start()]);
    assert.equal(a.session.id, b.session.id);
    assert.equal(f.sessionRows.size, 1);
    assert(f.calls.every(r => r.key === f.calls[0].key));
    results.sameIntent = true;
  }
  {
    const f = fixture();
    f.setFailure('after');
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    const initial = await f.service.summary('u1');
    const first = f.calls[0];
    const resumed = await f.start();
    assert.equal(f.sessionRows.size, 1);
    assert.deepEqual(f.calls.at(-1), first);
    assert.equal((await f.service.summary('u1')).attemptId, initial.attemptId);
    assert(resumed.session.url);
    results.lostAckRetried = true;
  }
  {
    const f = fixture();
    f.setFailure('before');
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    const initial = await f.service.summary('u1');
    f.advance(3 * 60 * 60 * 1000);
    f.setFailure(null);
    await expectCode(f.start(person('u1'), plus), 'CHECKOUT_STATUS_UNAVAILABLE');
    await expectCode(f.cancel(), 'CHECKOUT_STATUS_UNAVAILABLE');
    assert.equal((await f.service.summary('u1')).attemptId, initial.attemptId);
    assert.equal(f.sessionRows.size, 0);
    results.unknownNeverRotated = true;
  }
  {
    const f = fixture();
    const initial = await f.start();
    f.sessionRows.get(initial.session.id).status = 'expired';
    f.sessionRows.get(initial.session.id).url = null;
    const next = await f.start(person('u1'), plus);
    assert.notEqual(next.session.id, initial.session.id);
    assert.equal(f.sessionRows.size, 2);
    results.verifiedExpiryRotates = true;
  }
  {
    const f = fixture();
    const initial = await f.start();
    const slot = await f.service.summary('u1');
    await f.cancel();
    assert.equal(f.sessionRows.get(initial.session.id).status, 'expired');
    const second = await f.start(person('u1'), plus);
    await expectCode(
      f.service.cancel({ userId: 'u1', attemptId: slot.attemptId, stripe: f.stripe }),
      'CHECKOUT_CHANGED'
    );
    assert.equal(f.sessionRows.get(second.session.id).status, 'open');
    results.explicitCancellation = true;
  }
  {
    const f = fixture();
    const initial = await f.start();
    const sub = f.complete(initial.session.id);
    await expectCode(f.start(person('u1'), plus), 'CHECKOUT_CONFIRMATION_PENDING');
    await expectCode(f.cancel(), 'CHECKOUT_CONFIRMATION_PENDING');
    assert.equal(f.sessionRows.size, 1);
    const { attemptId } = await f.service.summary('u1');
    const recheck = () => f.service.recheckCompleted({ userId: 'u1', attemptId, stripe: f.stripe });
    await expectCode(
      f.service.recheckCompleted({ userId: 'u1', attemptId: 'other', stripe: f.stripe }),
      'CHECKOUT_CHANGED'
    );
    assert.deepEqual(await recheck(), { closed: false });
    assert.equal(f.sessionRows.size, 1);
    f.remoteSubs.get(sub).status = 'canceled';
    assert.deepEqual(await recheck(), { closed: true });
    assert.equal(await f.service.summary('u1'), null);
    const next = await f.start(person('u1'), plus);
    assert.notEqual(next.session.id, initial.session.id);
    results.completedPendingAndTerminal = true;
  }
  {
    const f = fixture();
    f.setFailure('after');
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    const first = [...f.sessionRows.keys()][0];
    f.complete(first);
    await expectCode(f.start(), 'CHECKOUT_CONFIRMATION_PENDING');
    assert.equal(f.sessionRows.size, 1);
    results.freshProviderState = true;
  }
  {
    const f = fixture();
    const u = person('u1');
    const customer = f.existingCustomer(u);
    const legacy = f.createFixtureSession({ customer, userId: u.id, selection: pro });
    await expectCode(f.start(u, plus), 'CHECKOUT_IN_PROGRESS');
    const adopted = await f.start(u, pro);
    assert.equal(adopted.session.id, legacy.id);
    assert.equal(f.calls.length, 0);
    await f.cancel();
    await f.start(u, plus);
    assert.equal(f.sessionRows.size, 2);
    results.legacyAdopted = true;
  }
  {
    const f = fixture();
    const u = person('u1');
    const customer = f.existingCustomer(u);
    const legacy = f.createFixtureSession({ customer, userId: u.id, selection: pro });
    f.sessionRows.get(legacy.id).status = 'complete';
    f.sessionRows.get(legacy.id).url = null;
    await expectCode(f.start(u), 'CHECKOUT_CONFIRMATION_PENDING');
    assert.equal(f.calls.length, 0);
    results.oldUnconfirmedBlocked = true;
  }
  {
    const f = fixture();
    f.stripe.checkout.sessions.list = async () => ({ data: [], has_more: true });
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    assert.equal(f.calls.length, 0);
    results.truncatedListBlocked = true;
  }
  {
    const f = fixture();
    const u = person('u1');
    const customer = f.existingCustomer(u);
    f.customers.get(customer).metadata.userId = 'other';
    await expectCode(f.start(u), 'CHECKOUT_STATUS_UNAVAILABLE');
    assert.equal(f.calls.length, 0);
    results.wrongCustomerBlocked = true;
  }
  {
    const f = fixture();
    f.disableStorage();
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    assert.equal(f.calls.length, 0);
    results.localFallbackBlocked = true;
  }
  {
    const f = fixture();
    const gate = deferred();
    const ready = deferred();
    const pending = f.start(person('u1'), pro, async customerId => {
      ready.release();
      await gate.wait;
      return {
        mode: 'subscription',
        customer: customerId,
        client_reference_id: 'u1',
        line_items: [{ price: pro.priceId, quantity: 1 }],
        metadata: { userId: 'u1', planId: pro.planId, billingInterval: pro.billingInterval },
        subscription_data: {
          metadata: { userId: 'u1', planId: pro.planId, billingInterval: pro.billingInterval },
        },
      };
    });
    await ready.wait;
    await f.cancel();
    gate.release();
    await expectCode(pending, 'CHECKOUT_CHANGED');
    assert.equal(f.sessionRows.size, 0);
    results.cancelBeforeProviderFences = true;
  }
  {
    const f = fixture();
    const gate = deferred();
    f.setGate(gate);
    const pending = f.start();
    while (f.sessionRows.size === 0) {
      await new Promise(r => setTimeout(r, 1));
    }
    await f.cancel();
    gate.release();
    await expectCode(pending, 'CHECKOUT_CHANGED');
    assert.equal(f.sessionRows.size, 1);
    assert.equal([...f.sessionRows.values()][0].status, 'expired');
    results.cancelDuringProviderFences = true;
  }
  {
    const f = fixture();
    await f.start(person('u1'), pro);
    await f.start(person('u2'), plus);
    assert.equal(f.sessionRows.size, 2);
    assert.equal((await f.service.summary('u1')).planId, 'pro');
    assert.equal((await f.service.summary('u2')).planId, 'pro_plus');
    results.accountIsolation = true;
  }
  {
    const f = fixture();
    const checkout = await f.start();
    const rows = new Map();
    const db = {
      insertIfAbsent: async (collection, filter, record) => {
        const key = `${filter.userId}:${filter['metadata.sessionId']}`;
        if (rows.has(key)) {
          return { inserted: false, document: rows.get(key) };
        }
        rows.set(key, record);
        return { inserted: true, document: record };
      },
    };
    await Promise.all([
      recordCheckoutPayment('u1', checkout.session, pro, db),
      recordCheckoutPayment('u1', checkout.session, pro, db),
    ]);
    assert.equal(rows.size, 1);
    await expectCode(
      recordCheckoutPayment('u1', checkout.session, plus, db),
      'CHECKOUT_STATUS_UNAVAILABLE'
    );
    assert.equal(rows.size, 1);
    results.paymentReferenceIdempotent = true;
  }
  {
    const f = fixture();
    f.userRows[0].stripeCustomerId = 'cus_only_owner';
    f.customers.set('cus_only_owner', { id: 'cus_only_owner', metadata: { userId: 'u1' } });
    const first = await f.start();
    assert.equal(first.session.customer, 'cus_only_owner');
    assert.equal(f.customers.size, 1);
    f.userRows[1].stripeCustomerId = 'cus_only_owner';
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    await expectCode(f.cancel(), 'CHECKOUT_STATUS_UNAVAILABLE');
    assert.equal(f.sessionRows.get(first.session.id).status, 'open');
    results.ownerRowCustomerReusedAndResumeFenced = true;
  }
  {
    const f = fixture();
    f.userRows.forEach(row => {
      row.stripeCustomerId = 'cus_shared';
    });
    f.customers.set('cus_shared', { id: 'cus_shared', metadata: { userId: 'u1' } });
    await expectCode(f.start(), 'CHECKOUT_STATUS_UNAVAILABLE');
    assert.equal(f.customers.size, 1);
    assert.equal(f.sessionRows.size, 0);
    results.duplicateOwnerRowsBlockCreation = true;
  }
  return results;
}
if (require.main === module) {
  run()
    .then(results => console.log(JSON.stringify(results)))
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}
module.exports = { fixture, person, pro, plus, expectCode, run };

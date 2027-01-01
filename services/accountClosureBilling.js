'use strict';

const { randomUUID } = require('node:crypto');
const { assertCustomerBindings } = require('./billingCustomerBindings');

const CASES = 'account_closure_billing';
const STRICT = Object.freeze({ throwOnError: true });
const ENDED = new Set(['canceled', 'incomplete_expired']);
const OPEN = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']);

function present(value) {
  return typeof value === 'string' && value.length > 0;
}

function unavailable() {
  return Object.assign(
    new Error('Billing records could not be checked or saved. Please try again.'),
    { code: 'BILLING_RECONCILIATION_UNAVAILABLE', status: 503 }
  );
}

function rowScope(row) {
  return {
    id: row.localSubscriptionId,
    userId: row.userId,
    stripeSubscriptionId: row.stripeSubscriptionId,
  };
}

function sameProvider(record, row) {
  const customer = record?.customer;
  return (
    record?.id === row.stripeSubscriptionId &&
    (typeof customer === 'string' ? customer : customer?.id) === row.stripeCustomerId &&
    (!record.metadata?.userId || record.metadata.userId === row.userId)
  );
}

function ownerView(row) {
  return {
    id: row.id,
    stripeSubscriptionId: row.stripeSubscriptionId,
    state: row.state,
    reason: row.reason,
    requestedAt: row.requestedAt,
    checkedAt: row.checkedAt || null,
    providerStatus: row.providerStatus || null,
  };
}

function createClosureBilling(db, getStripe) {
  async function savePending(row, reason) {
    // A slow or repeated attempt must never reopen a case another worker confirmed.
    const previous = Date.parse(row.checkedAt);
    const checkedAt = new Date(
      Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)
    ).toISOString();
    await db.updateOne(
      CASES,
      {
        id: row.id,
        state: 'pending',
        checkedAt: Object.hasOwn(row, 'checkedAt') ? row.checkedAt : { $exists: false },
      },
      { $set: { reason, checkedAt } },
      STRICT
    );
    const current = await db.findOne(CASES, { id: row.id }, { ...STRICT, requireCurrent: true });
    if (
      !current ||
      (current.state !== 'confirmed' &&
        !(current.state === 'pending' && Date.parse(current.checkedAt) >= Date.parse(checkedAt)))
    ) {
      throw unavailable();
    }
    return current;
  }

  async function scopedSubscription(row) {
    const matches = await db.find(
      'subscriptions',
      { stripeSubscriptionId: row.stripeSubscriptionId },
      STRICT
    );
    return (
      matches.length === 1 &&
      matches[0].id === row.localSubscriptionId &&
      matches[0].userId === row.userId &&
      matches[0].stripeCustomerId === row.stripeCustomerId
    );
  }

  async function accountChangeCommitted(row) {
    const user = await db.findOne('users', { id: row.userId }, STRICT);
    if (user === null) {
      return true;
    }
    if (!user || user.role !== 'customer') {
      return false;
    }
    // A completed trade-to-customer conversion explicitly ends this exact contract's local access
    // in the same transaction as the role change. An ordinary surviving customer is not sufficient.
    return Boolean(
      await db.findOne(
        'subscriptions',
        {
          ...rowScope(row),
          stripeCustomerId: row.stripeCustomerId,
          accessEndedForStripeSubscription: row.stripeSubscriptionId,
        },
        STRICT
      )
    );
  }

  async function providerState(row, cancelIfOpen) {
    if (!(await accountChangeCommitted(row))) {
      return { reason: 'awaiting_local_closure' };
    }
    if (!present(row.stripeCustomerId) || !(await scopedSubscription(row))) {
      return { reason: 'ownership_review' };
    }
    try {
      await assertCustomerBindings(db, { id: row.userId }, row.stripeCustomerId, unavailable);
    } catch {
      // Ambiguous historical references and unavailable local evidence both require review.
      return { reason: 'ownership_review' };
    }
    const stripe = getStripe();
    if (!stripe) {
      return { reason: 'provider_unavailable' };
    }
    const customer = await stripe.customers.retrieve(row.stripeCustomerId);
    if (
      customer?.deleted ||
      customer?.id !== row.stripeCustomerId ||
      customer.metadata?.userId !== row.userId
    ) {
      return { reason: 'ownership_review' };
    }
    const remote = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
    if (!sameProvider(remote, row)) {
      return { reason: 'ownership_review' };
    }
    if (ENDED.has(remote.status)) {
      return { terminal: remote.status };
    }
    if (!OPEN.has(remote.status)) {
      return { reason: 'provider_unconfirmed' };
    }
    if (!cancelIfOpen) {
      return { reason: 'provider_still_open' };
    }
    // Existing account-closure cancellation, only against an exact, independently bound contract.
    // A successful call or timeout is not final evidence. Always read current provider status.
    const claimed = await db.updateOne(
      CASES,
      { id: row.id, state: 'pending', cancellationDispatched: false },
      { $set: { cancellationDispatched: true } },
      STRICT
    );
    if (!claimed) {
      return { reason: 'provider_unconfirmed' };
    }
    await stripe.subscriptions.cancel(row.stripeSubscriptionId);
    const current = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
    return sameProvider(current, row) && ENDED.has(current.status)
      ? { terminal: current.status }
      : { reason: 'provider_unconfirmed' };
  }

  async function localTerminal(row, status, now) {
    const filter = { ...rowScope(row), stripeCustomerId: row.stripeCustomerId };
    const fields = {
      status,
      plan: 'free',
      cancelReason: 'Account closure',
      currentPeriodEnd: now,
      updatedAt: now,
    };
    if (status === 'canceled') {
      fields.canceledAt = now;
    }
    const changed = await db.updateOne('subscriptions', filter, { $set: fields }, STRICT);
    if (
      !changed &&
      !(await db.findOne('subscriptions', { ...filter, status, plan: 'free' }, STRICT))
    ) {
      return false;
    }
    return true;
  }

  async function reconcile(row, cancelIfOpen = false) {
    if (row.state === 'confirmed') {
      return row;
    }
    let result;
    try {
      result = await providerState(row, cancelIfOpen);
    } catch {
      result = { reason: 'provider_unavailable' };
    }
    if (!result.terminal) {
      return savePending(row, result.reason);
    }
    const now = new Date().toISOString();
    if (!(await localTerminal(row, result.terminal, now))) {
      return savePending(row, 'ownership_review');
    }
    await db.updateOne(
      CASES,
      { id: row.id, state: 'pending' },
      {
        $set: {
          state: 'confirmed',
          reason: 'provider_verified',
          providerStatus: result.terminal,
          checkedAt: now,
        },
      },
      STRICT
    );
    const current = await db.findOne(CASES, { id: row.id }, STRICT);
    if (!current) {
      throw unavailable();
    }
    return current;
  }

  async function register(userId, subscription) {
    const key = {
      userId,
      localSubscriptionId: subscription.id,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      stripeCustomerId: subscription.stripeCustomerId || null,
    };
    const result = await db.insertIfAbsent(CASES, key, {
      ...key,
      id: randomUUID(),
      state: 'pending',
      reason: 'awaiting_local_closure',
      cancellationDispatched: false,
      requestedAt: new Date().toISOString(),
    });
    const saved = result?.document;
    if (
      !present(saved?.id) ||
      !['pending', 'confirmed'].includes(saved.state) ||
      !Object.entries(key).every(([k, v]) => saved[k] === v)
    ) {
      throw unavailable();
    }
    return saved;
  }

  async function journalAccount(userId, roleChange) {
    let subscriptions;
    const cases = [];
    try {
      if (!present(userId)) {
        throw unavailable();
      }
      subscriptions = await db.find('subscriptions', { userId }, STRICT);
      if (!Array.isArray(subscriptions)) {
        throw unavailable();
      }
      if (
        roleChange &&
        db.getDatabaseType?.() === 'local' &&
        subscriptions.some(sub => sub?.stripeSubscriptionId || sub?.plan !== 'free')
      ) {
        // A paid downgrade must commit its journal and new account role together.
        throw unavailable();
      }
      // Persist every known provider reference before any external or irreversible account action.
      for (const sub of subscriptions) {
        if (
          !present(sub?.id) ||
          sub.userId !== userId ||
          (sub.stripeCustomerId !== null &&
            sub.stripeCustomerId !== undefined &&
            !present(sub.stripeCustomerId)) ||
          (sub.stripeSubscriptionId !== null &&
            sub.stripeSubscriptionId !== undefined &&
            !present(sub.stripeSubscriptionId))
        ) {
          throw unavailable();
        }
        if (sub.stripeSubscriptionId) {
          cases.push(await register(userId, sub));
          if (roleChange) {
            const scope = { id: sub.id, userId, stripeSubscriptionId: sub.stripeSubscriptionId };
            const access = { accessEndedForStripeSubscription: sub.stripeSubscriptionId };
            const changed = await db.updateOne('subscriptions', scope, { $set: access }, STRICT);
            if (!changed && !(await db.findOne('subscriptions', { ...scope, ...access }, STRICT))) {
              throw unavailable();
            }
          }
        }
      }
    } catch {
      throw unavailable();
    }
    const grants = subscriptions
      .filter(sub => !sub.stripeSubscriptionId && !ENDED.has(sub.status))
      .map(sub => ({
        id: sub.id,
        userId,
        stripeSubscriptionId: sub.stripeSubscriptionId === null ? null : { $exists: false },
      }));
    // A deletion with live unbilled grants must commit its last two local writes atomically.
    if (!roleChange && grants.length && db.getDatabaseType?.() === 'local') {
      throw unavailable();
    }
    const local = roleChange ? await endLocalGrants(grants) : 0;
    return { cases, local, grants: roleChange ? [] : grants };
  }

  async function endLocalGrants(grants) {
    for (const scope of grants) {
      // Match only the snapshotted manual row, never a replacement provider-linked contract.
      const now = new Date().toISOString();
      const changed = await db.updateOne(
        'subscriptions',
        scope,
        {
          $set: {
            status: 'canceled',
            plan: 'free',
            canceledAt: now,
            cancelReason: 'Account closure',
            currentPeriodEnd: now,
            updatedAt: now,
          },
        },
        STRICT
      );
      if (
        !changed &&
        !(await db.findOne('subscriptions', { ...scope, status: 'canceled', plan: 'free' }, STRICT))
      ) {
        throw unavailable();
      }
    }
    return grants.length;
  }

  async function commitAccountRemoval(userId, handoff, removeUser) {
    const commit = async () => {
      const removed = await removeUser();
      if (!removed) {
        throw new Error(`Failed to delete user ${userId}`);
      }
      const local = await endLocalGrants(handoff.grants);
      return { removed, local };
    };
    // No provider requests inside a transaction. A failed removal leaves every local grant
    // usable; if closing a changed grant fails, PostgreSQL rolls the account removal back.
    const result = handoff.grants.length
      ? await db.withTransaction(commit, { requireRollback: true })
      : await commit();
    handoff.local = result.local;
    return result.removed;
  }

  async function journal(userId, roleChange = false) {
    try {
      return await journalAccount(userId, roleChange);
    } catch {
      throw unavailable();
    }
  }

  async function finish({ cases, local }) {
    const result = { pending: 0, confirmed: 0, local };
    for (const row of cases) {
      try {
        // A request can claim the provider action only after its local account change commits.
        const reconciled = await reconcile(row, true);
        result[reconciled.state === 'confirmed' ? 'confirmed' : 'pending']++;
      } catch {
        // The obligation was saved before the attempt. Never report cancellation from a timeout or failed write.
        result.pending++;
      }
    }
    return result;
  }

  async function list(skip = 0) {
    const rows = await db.findWithOptions(
      CASES,
      { state: 'pending' },
      { ...STRICT, requireCurrent: true, sort: { requestedAt: 1, id: 1 }, skip, limit: 51 }
    );
    return { cases: rows.slice(0, 50).map(ownerView), more: rows.length > 50 };
  }

  async function recheck(id) {
    const row = await db.findOne(CASES, { id }, STRICT);
    if (!row) {
      return null;
    }
    return ownerView(await reconcile(row)); // Owner rechecks only READ the provider; never cancel or refund.
  }

  return { journal, commitAccountRemoval, finish, list, recheck };
}

function runtime() {
  return createClosureBilling(
    require('../db-unified'),
    require('../config/stripe').getStripeClient
  );
}

module.exports = { createClosureBilling, runtime };

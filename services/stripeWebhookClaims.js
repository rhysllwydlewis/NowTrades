'use strict';

const { randomUUID } = require('node:crypto');
const dbUnified = require('../db-unified');
const connection = require('../db');

const EVENTS = 'webhook_events';
const RESOURCES = 'stripe_webhook_resource_claims';
const STRICT = Object.freeze({ throwOnError: true });
const LEASE_MS = 120000;

function unavailable(message = 'Stripe webhook storage is unavailable; retry required.') {
  const error = new Error(message);
  error.code = 'STRIPE_WEBHOOK_RETRY';
  return error;
}

function reference(value) {
  return typeof value === 'string' ? value : value?.id;
}

/** Durable event claim plus per-customer fencing. No local-file fallback or timestamp-only ordering. */
function createWebhookClaims({
  db = dbUnified,
  getClient = () => connection.getClient(),
  now = Date.now,
  uuid = randomUUID,
} = {}) {
  async function ensureStorage() {
    await db.initializeDatabase();
    if (
      db.getDatabaseType() !== 'mongodb' ||
      !db.getDatabaseStatus().connected ||
      !getClient()?.startSession
    ) {
      throw unavailable();
    }
  }

  const expiry = () => new Date(now() + LEASE_MS).toISOString();

  function eventIdentity(event) {
    const eventId = event?.id;
    if (
      typeof eventId !== 'string' ||
      !eventId ||
      typeof event.type !== 'string' ||
      !event.data?.object
    ) {
      throw unavailable('A complete Stripe event identity is required.');
    }
    return { eventId, eventType: event.type, objectId: event.data.object.id || null };
  }
  function processedClaim(existing) {
    const processed = existing.processedAt && (!existing.state || existing.state === 'processed');
    if (!processed) {
      return null;
    }
    const delivered = new Set(
      Array.isArray(existing.deliveredEffects) ? existing.deliveredEffects : []
    );
    const pending = Array.isArray(existing.pendingEffects) ? existing.pendingEffects : [];
    return { duplicate: true, effects: pending.filter(effect => !delivered.has(effect.key)) };
  }
  async function reclaimEvent(existing, initial) {
    if (existing.state === 'processing' && Date.parse(existing.leaseUntil) > now()) {
      throw unavailable('Stripe event is already being processed.');
    }
    if (!['processing', 'retryable'].includes(existing.state) || !existing.token) {
      throw unavailable();
    }
    const changed = await db.updateOne(
      EVENTS,
      {
        eventId: existing.eventId,
        token: existing.token,
        state: existing.state,
        leaseUntil: existing.leaseUntil,
      },
      { $set: initial },
      STRICT
    );
    if (!changed) {
      throw unavailable('Another worker is processing this Stripe event.');
    }
    return initial;
  }
  async function claimEvent(event) {
    const identity = eventIdentity(event);
    const initial = { ...identity, token: uuid(), state: 'processing', leaseUntil: expiry() };
    const result = await db.insertIfAbsent(EVENTS, { eventId: identity.eventId }, initial);
    const existing = result?.document;
    if (!existing || existing.eventId !== identity.eventId) {
      throw unavailable();
    }
    if (result.inserted) {
      return initial;
    }
    if (
      existing.eventType &&
      (existing.eventType !== identity.eventType || existing.objectId !== identity.objectId)
    ) {
      throw unavailable('This Stripe event identity has conflicting contents.');
    }
    const processed = processedClaim(existing);
    if (processed) {
      return processed;
    }
    if (!existing.eventType) {
      throw unavailable();
    }
    return reclaimEvent(existing, initial);
  }

  async function claimResource(event) {
    // A verified Stripe event supplies the customer ID for all subscription/invoice/checkout
    // transitions. Resource claims ensure no older provider read can commit after a newer read.
    const object = event.data.object;
    const referenceId =
      reference(object.customer) || reference(object.subscription) || object.id || event.id;
    const id = `stripe-resource:${referenceId}`;
    const token = uuid();
    const initial = { _id: id, token, state: 'held', leaseUntil: expiry() };
    const result = await db.insertIfAbsent(RESOURCES, { _id: id }, initial);
    const existing = result?.document;
    if (!existing || existing._id !== id) {
      throw unavailable();
    }
    if (result.inserted) {
      return initial;
    }
    if (existing.state === 'held' && Date.parse(existing.leaseUntil) > now()) {
      throw unavailable('Another Stripe event for this customer is being processed.');
    }
    if (!['held', 'idle'].includes(existing.state) || !existing.token) {
      throw unavailable();
    }
    const changed = await db.updateOne(
      RESOURCES,
      { _id: id, token: existing.token, state: existing.state, leaseUntil: existing.leaseUntil },
      { $set: { token, state: 'held', leaseUntil: initial.leaseUntil } },
      STRICT
    );
    if (!changed) {
      throw unavailable('Another Stripe event for this customer is being processed.');
    }
    return initial;
  }

  async function releaseResource(resource) {
    if (resource) {
      await db.updateOne(
        RESOURCES,
        { _id: resource._id, token: resource.token, state: 'held' },
        { $set: { state: 'idle', leaseUntil: new Date(0).toISOString() } },
        STRICT
      );
    }
  }

  async function fence(claim, resource) {
    // Every critical DB write occurs in the same adapter transaction as these token writes.
    // A worker whose lease was taken over cannot commit the stale provider snapshot.
    const until = expiry();
    const eventFence = await db.updateOne(
      EVENTS,
      { eventId: claim.eventId, token: claim.token, state: 'processing' },
      {
        $set: {
          leaseUntil: until,
          committingAt: new Date(now()).toISOString(),
          fenceToken: uuid(),
        },
      },
      STRICT
    );
    if (!eventFence) {
      throw unavailable();
    }
    const resourceFence = await db.updateOne(
      RESOURCES,
      { _id: resource._id, token: resource.token, state: 'held' },
      {
        $set: {
          leaseUntil: until,
          committingAt: new Date(now()).toISOString(),
          fenceToken: uuid(),
        },
      },
      STRICT
    );
    if (!resourceFence) {
      throw unavailable();
    }
  }

  async function finish(claim, pendingEffects = []) {
    const marked = await db.updateOne(
      EVENTS,
      { eventId: claim.eventId, token: claim.token, state: 'processing' },
      {
        $set: {
          state: 'processed',
          processedAt: new Date(now()).toISOString(),
          leaseUntil: new Date(0).toISOString(),
          pendingEffects,
          deliveredEffects: [],
        },
      },
      STRICT
    );
    if (!marked) {
      throw unavailable();
    }
  }

  async function retryable(claim) {
    if (claim) {
      await db.updateOne(
        EVENTS,
        { eventId: claim.eventId, token: claim.token, state: 'processing' },
        { $set: { state: 'retryable', leaseUntil: new Date(0).toISOString() } },
        STRICT
      );
    }
  }

  async function completeEffect(eventId, key) {
    const changed = await db.updateOne(
      EVENTS,
      { eventId, state: 'processed' },
      { $addToSet: { deliveredEffects: key } },
      STRICT
    );
    if (!changed) {
      const row = await db.findOne(EVENTS, { eventId, state: 'processed' }, STRICT);
      if (!row?.deliveredEffects?.includes(key)) {
        throw unavailable('A completed Stripe billing effect could not be recorded.');
      }
    }
  }

  /** Prepare provider data outside the transaction; commit fenced local writes atomically. */
  async function run(event, prepare, apply) {
    await ensureStorage();
    const claim = await claimEvent(event);
    if (claim.duplicate) {
      return claim;
    }
    let resource = null;
    let session = null;
    try {
      resource = await claimResource(event);
      const prepared = await prepare();
      session = getClient().startSession();
      const result = await session.withTransaction(async () => {
        await fence(claim, resource);
        const effects = await apply(prepared);
        // Financial rewards and public visibility enforcement are durable, idempotent effects.
        // Email notifications are best effort and contain no entitlement mutation.
        const keyed = effects.map(effect =>
          ['partnerBonus', 'enforceLimits'].includes(effect.kind)
            ? { ...effect, key: `${effect.kind}:${effect.userId}` }
            : effect
        );
        await finish(
          claim,
          keyed.filter(effect => effect.key)
        );
        await releaseResource(resource);
        return { duplicate: false, effects: keyed };
      });
      return result;
    } catch (error) {
      // If commit succeeded but the response was lost, the CAS will not move a processed event
      // back to retryable. If it failed, Stripe can retry the same event safely.
      await Promise.allSettled([retryable(claim), releaseResource(resource)]);
      throw error;
    } finally {
      if (session) {
        await session.endSession();
      }
    }
  }

  /** Notification-only legacy handlers still share the event claim, so a concurrent duplicate
   * cannot run twice. They must not change subscription entitlement.
   */
  async function runLegacy(event, work) {
    await ensureStorage();
    const claim = await claimEvent(event);
    if (claim.duplicate) {
      return claim;
    }
    let resource = null;
    try {
      resource = await claimResource(event);
      await work();
      await finish(claim);
      return { duplicate: false };
    } catch (error) {
      await Promise.allSettled([retryable(claim)]);
      throw error;
    } finally {
      await releaseResource(resource);
    }
  }

  return { run, runLegacy, completeEffect };
}

module.exports = { createWebhookClaims, stripeWebhookClaims: createWebhookClaims(), reference };

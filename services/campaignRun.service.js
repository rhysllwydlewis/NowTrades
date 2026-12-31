'use strict';

const { createHash, randomUUID } = require('crypto');
const { isDeepStrictEqual } = require('util');
const db = require('../db-unified');
const { campaignOutcomeCounts, emailDeliveryOutcome } = require('./emailDeliveryReceipt');

const COLLECTION = 'campaign_runs';
const BATCH_SIZE = 50;
const strict = { throwOnError: true, requireCurrent: true };
const safeRef = value =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : undefined;
const canonical = value => JSON.parse(JSON.stringify(value));
const recipientKey = (salt, email) =>
  createHash('sha256').update(salt).update('\0').update(email).digest('hex');
const atomic = (work, recurring = false) =>
  db.withTransaction(work, {
    requireRollback: true,
    lockCollections: recurring ? [COLLECTION, 'settings'] : [COLLECTION],
  });
const findRun = id => db.findOne(COLLECTION, { id }, strict);

function runError(message, status = 503) {
  return Object.assign(new Error(message), { status });
}

function verifyOwner(run, actor, config) {
  if (
    run.actor !== actor ||
    (config && !isDeepStrictEqual(canonical(run.config), canonical(config)))
  ) {
    throw runError(
      'Campaign reference belongs to a different campaign. Resume the original campaign.',
      409
    );
  }
}

async function persist(run, previous, insert = false) {
  const record = { ...run };
  delete record._id;
  const expected = { ...record, revision: randomUUID(), updatedAt: new Date().toISOString() };
  const written = insert
    ? await db.insertOne(COLLECTION, expected, strict)
    : await db.updateOne(
        COLLECTION,
        { id: run.id, revision: previous },
        { $set: expected },
        strict
      );
  if (!written) {
    throw runError('Campaign progress could not be confirmed.');
  }
  const confirmed = await findRun(run.id);
  if (
    !confirmed ||
    confirmed.revision !== expected.revision ||
    !isDeepStrictEqual(canonical(confirmed.recipients), canonical(expected.recipients))
  ) {
    throw runError('Campaign progress readback did not match.');
  }
  return confirmed;
}

async function prepare({ id, actor, config, collect }) {
  const existing = await findRun(id);
  if (existing) {
    verifyOwner(existing, actor, config);
    return existing;
  }
  if (!config) {
    throw runError('Campaign reference not found.', 404);
  }
  // A genuine empty audience is also recorded so a later retry cannot pick up
  // newly eligible recipients and unexpectedly send a previous campaign.
  const eligible = await collect(config.audience);
  return atomic(async () => {
    const raced = await findRun(id);
    if (raced) {
      verifyOwner(raced, actor, config);
      return raced;
    }
    const salt = randomUUID();
    const recipients = [...new Set(eligible.map(r => recipientKey(salt, r.email)))].map(key => ({
      key,
      state: 'pending',
    }));
    return persist(
      {
        id,
        actor,
        config: canonical(config),
        salt,
        recipients,
        createdAt: new Date().toISOString(),
      },
      null,
      true
    );
  });
}

function runSummary(run) {
  const counts = campaignOutcomeCounts(run.recipients.length);
  let pending = 0;
  let claimed = 0;
  for (const recipient of run.recipients) {
    if (recipient.state === 'pending') {
      pending++;
    } else if (recipient.state === 'claimed') {
      claimed++;
      counts.unknown++;
    } else if (Object.prototype.hasOwnProperty.call(counts, recipient.state)) {
      counts[recipient.state]++;
    } else {
      counts.unknown++;
    }
    if (recipient.outboxUnavailable) {
      counts.outboxUnavailable++;
    }
  }
  return {
    ...counts,
    sent: counts.accepted,
    pending,
    claimed,
    complete: pending === 0 && claimed === 0,
  };
}

async function getRun({ id, actor }) {
  const run = await findRun(id);
  if (!run) {
    return null;
  }
  verifyOwner(run, actor);
  return { id, ...runSummary(run) };
}

// A durable claim is recorded before ANY provider call. A crash or missing
// settlement leaves it unconfirmed forever; neither concurrent nor restarted
// workers automatically re-dispatch a claimed recipient.
async function claimBatch(id, fresh, shouldContinue) {
  return atomic(async () => {
    if (shouldContinue && !(await shouldContinue())) {
      return null;
    }
    const run = await findRun(id);
    const pending = run.recipients.filter(r => r.state === 'pending').slice(0, BATCH_SIZE);
    if (!pending.length) {
      return null;
    }
    const batch = new Set(pending.map(r => r.key));
    const claim = randomUUID();
    const now = new Date().toISOString();
    const recipients = run.recipients.map(r =>
      !batch.has(r.key)
        ? r
        : fresh.has(r.key)
          ? {
              ...r,
              state: 'claimed',
              claim,
              attemptTag: `campaign-attempt-${randomUUID()}`,
              claimedAt: now,
            }
          : { ...r, state: 'suppressed', settledAt: now }
    );
    await persist({ ...run, recipients }, run.revision);
    return {
      claim,
      entries: recipients
        .filter(r => r.claim === claim)
        .map(r => ({ key: r.key, attemptTag: r.attemptTag })),
    };
  }, Boolean(shouldContinue));
}

async function settleBatch(id, claim, results) {
  return atomic(async () => {
    const run = await findRun(id);
    const now = new Date().toISOString();
    const recipients = run.recipients.map(r => {
      if (r.claim !== claim || r.state !== 'claimed' || !results.has(r.key)) {
        return r;
      }
      const outcome = results.get(r.key);
      if (outcome.state === 'pending') {
        // The claim owner confirms no handoff began. Only this exact claim
        // may return to pending; a lost worker never does so automatically.
        return { key: r.key, state: 'pending' };
      }
      return { ...r, ...outcome, settledAt: now };
    });
    return persist({ ...run, recipients }, run.revision);
  });
}

async function reconcileRun(run) {
  const unresolved = run.recipients.filter(
    r => ['claimed', 'unknown'].includes(r.state) && r.attemptTag
  );
  if (!unresolved.length) {
    return run;
  }
  let logs;
  try {
    logs = await db.find(
      'email_logs',
      { tags: { $in: unresolved.map(r => r.attemptTag) } },
      strict
    );
  } catch {
    return run;
  }
  const evidence = new Map();
  for (const recipient of unresolved) {
    const matched = logs.filter(
      log => Array.isArray(log.tags) && log.tags.includes(recipient.attemptTag)
    );
    if (matched.length !== 1) {
      continue; // ambiguous evidence is not a confirmation
    }
    const log = matched[0];
    let state;
    if (
      log.provider === 'postmark' &&
      safeRef(log.postmarkMessageId) &&
      ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'spam_complaint'].includes(log.status)
    ) {
      state = 'accepted';
    } else if (['failed', 'suppressed', 'outbox'].includes(log.status)) {
      state = log.status === 'outbox' && log.outboxSaved === false ? 'failed' : log.status;
    }
    if (state) {
      evidence.set(recipient.key, {
        state,
        attemptTag: recipient.attemptTag,
        emailLogId: log.id,
        ...(log.outboxSaved === false ? { outboxUnavailable: true } : {}),
      });
    }
  }
  if (!evidence.size) {
    return run;
  }
  return atomic(async () => {
    const current = await findRun(run.id);
    const now = new Date().toISOString();
    const recipients = current.recipients.map(r =>
      ['claimed', 'unknown'].includes(r.state) && evidence.get(r.key)?.attemptTag === r.attemptTag
        ? { ...r, ...evidence.get(r.key), settledAt: now }
        : r
    );
    return persist({ ...current, recipients }, current.revision);
  });
}

async function runCampaign({ id, actor, config, collect, dispatch, shouldContinue }) {
  let run = await reconcileRun(await prepare({ id, actor, config, collect }));
  while (run.recipients.some(r => r.state === 'pending')) {
    let fresh;
    try {
      fresh = new Map(
        (await collect(run.config.audience)).map(r => [recipientKey(run.salt, r.email), r])
      );
    } catch {
      break; // untouched recipients remain pending; never guess consent
    }
    const batch = await claimBatch(id, fresh, shouldContinue);
    if (!batch) {
      break;
    }
    const results = new Map();
    if (!batch.entries.length) {
      run = await findRun(id);
      continue;
    }
    // The first consent read precedes the durable claim and may have become
    // stale while waiting on a storage lock. Re-check the current audience
    // only after the claim commits, before any provider handoff.
    let current;
    try {
      current = new Map(
        (await collect(run.config.audience)).map(r => [recipientKey(run.salt, r.email), r])
      );
      if (shouldContinue && !(await shouldContinue())) {
        current = null;
      }
    } catch {
      current = null;
    }
    if (!current) {
      for (const { key } of batch.entries) {
        results.set(key, { state: 'pending' });
      }
      await settleBatch(id, batch.claim, results);
      break;
    }
    await Promise.all(
      batch.entries.map(async ({ key, attemptTag }) => {
        if (!current.has(key)) {
          results.set(key, { state: 'suppressed' });
          return;
        }
        let receipt;
        try {
          receipt = await dispatch(run.config, current.get(key), attemptTag);
        } catch (err) {
          receipt = err;
        }
        results.set(key, {
          state: emailDeliveryOutcome(receipt),
          ...(receipt?.outboxSaved === false ? { outboxUnavailable: true } : {}),
          ...(safeRef(receipt?.emailLogId) ? { emailLogId: receipt.emailLogId } : {}),
        });
      })
    );
    run = await settleBatch(id, batch.claim, results);
  }
  return { id, ...runSummary(await findRun(id)) };
}

async function recurringRunProgress() {
  const rows = await db.find(COLLECTION, { actor: 'newsletter-scheduler' }, strict);
  const summaries = rows
    .filter(
      row => row.actor === 'newsletter-scheduler' && /^newsletter:\d{4}-\d{2}-\d{2}$/.test(row.id)
    )
    .sort((a, b) => b.id.localeCompare(a.id))
    .map(row => ({ id: row.id, ...runSummary(row) }));
  return {
    latestRun: summaries[0] || null,
    priorIncompleteRuns: summaries.slice(1).filter(row => !row.complete || row.unknown > 0),
  };
}

async function latestRecurringRun() {
  return (await recurringRunProgress()).latestRun;
}

module.exports = { runCampaign, getRun, latestRecurringRun, recurringRunProgress, COLLECTION };

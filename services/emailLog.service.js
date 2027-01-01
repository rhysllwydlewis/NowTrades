'use strict';

const dbUnified = require('../db-unified');
const { createHash } = require('node:crypto');
const { emailDateFilter } = require('../utils/emailReportingDates');
const STRICT = { throwOnError: true, requireCurrent: true };

const COLLECTION = 'email_logs';
const STATUS_VALUES = new Set([
  'attempted',
  'outbox',
  'queued',
  'sent',
  'failed',
  'delivered',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'suppressed',
  'unknown',
]);

const SAFE_TEMPLATE_KEYS = new Set([
  'template',
  'category',
  'audience',
  'isTest',
  'test',
  'campaign',
  'campaignId',
  'title',
  'role',
  'source',
]);

function nowIso() {
  return new Date().toISOString();
}

function normaliseRecipients(to) {
  if (Array.isArray(to)) {
    return to
      .map(String)
      .flatMap(value => value.split(','))
      .map(v => v.trim())
      .filter(Boolean);
  }
  return String(to || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
}

function normaliseTags(tags) {
  if (!tags) {
    return [];
  }
  if (Array.isArray(tags)) {
    return tags
      .map(String)
      .map(v => v.trim())
      .filter(Boolean)
      .slice(0, 10);
  }
  return String(tags)
    .split(',')
    .map(v => v.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function safeString(value, max = 500) {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value).slice(0, max);
}

function summariseTemplateData(templateData = {}) {
  if (!templateData || typeof templateData !== 'object' || Array.isArray(templateData)) {
    return null;
  }
  const summary = {};
  for (const [key, value] of Object.entries(templateData)) {
    const lower = key.toLowerCase();
    if (
      lower.includes('token') ||
      lower.includes('secret') ||
      lower.includes('password') ||
      lower.includes('link') ||
      lower.includes('url') ||
      lower.includes('body') ||
      lower.includes('message') ||
      lower.includes('html') ||
      lower.includes('text')
    ) {
      continue;
    }
    if (!SAFE_TEMPLATE_KEYS.has(key) && !SAFE_TEMPLATE_KEYS.has(lower)) {
      continue;
    }
    if (['string', 'number', 'boolean'].includes(typeof value)) {
      summary[key] = typeof value === 'string' ? value.slice(0, 160) : value;
    }
  }
  return Object.keys(summary).length > 0 ? summary : null;
}

function publicLogIdentity(log) {
  return {
    id: log.id,
    to: log.to,
    recipients: log.recipients || [],
    from: log.from || null,
    subject: log.subject || '(from template)',
    template: log.template || null,
    templateDataSummary: log.templateDataSummary || null,
    messageStream: log.messageStream || 'outbound',
    tags: log.tags || [],
  };
}

function publicLogDelivery(log) {
  // Old outbox attempts were incorrectly stored as sent; never expose
  // their synthetic receipt as provider acceptance.
  const status =
    log.status === 'sent' && log.provider === 'outbox'
      ? 'outbox'
      : log.status === 'sent' && (log.provider !== 'postmark' || !log.postmarkMessageId)
        ? 'unknown'
        : log.status || 'unknown';
  return {
    provider: log.provider || 'postmark',
    outboxSaved: typeof log.outboxSaved === 'boolean' ? log.outboxSaved : null,
    status,
    postmarkMessageId: log.provider === 'outbox' ? null : log.postmarkMessageId || null,
    attemptedAt: log.attemptedAt || null,
    sentAt: ['outbox', 'suppressed', 'unknown'].includes(status) ? null : log.sentAt || null,
  };
}

function publicLogEventTimes(log) {
  return {
    lastEventAt: log.lastEventAt || null,
    lastEventType: log.lastEventType || null,
    lastEventTimeSource: log.lastEventTimeSource || null,
    statusEventTimeSource: log.statusEventTimeSource || null,
    lastEventReceiptAt: log.lastEventReceiptAt || null,
    lastEventReceivedAt: log.lastEventReceivedAt || null,
    statusEventAt: log.statusEventAt || null,
    errorMessage: log.errorMessage || null,
    createdAt: log.createdAt || null,
    updatedAt: log.updatedAt || null,
  };
}

function toPublicLog(log, includeEvents = false) {
  if (!log) {
    return null;
  }
  const safe = {
    ...publicLogIdentity(log),
    ...publicLogDelivery(log),
    ...publicLogEventTimes(log),
  };
  if (includeEvents) {
    safe.events = Array.isArray(log.events) ? log.events : [];
  }
  return safe;
}

function createAttempt(options = {}) {
  const timestamp = nowIso();
  const recipients = normaliseRecipients(options.to);
  const log = {
    id: dbUnified.uid('email_log'),
    to: recipients.join(', '),
    recipients,
    from: safeString(options.from, 320),
    subject: safeString(options.subject || '(from template)', 500),
    template: safeString(options.template, 120),
    templateDataSummary: summariseTemplateData(options.templateData),
    messageStream: safeString(options.messageStream || 'outbound', 120),
    tags: normaliseTags(options.tags),
    provider: options.provider || 'postmark',
    status: 'attempted',
    postmarkMessageId: null,
    attemptedAt: timestamp,
    sentAt: null,
    lastEventAt: null,
    errorMessage: null,
    events: [
      {
        type: 'Attempted',
        timestamp,
        recipient: recipients[0] || null,
        summary: 'Send attempted',
        details: null,
      },
    ],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return dbUnified.insertOne(COLLECTION, log);
}

function updateStatus(id, updates = {}) {
  if (!id) {
    return false;
  }
  const set = { ...updates, updatedAt: nowIso() };
  if (set.status && !STATUS_VALUES.has(set.status)) {
    set.status = 'unknown';
  }
  return dbUnified.updateOne(COLLECTION, id, set);
}

function buildFilter(query = {}) {
  const filter = {};
  const like = field => {
    const value = typeof query[field] === 'string' ? query[field].trim() : '';
    return value ? value.slice(0, 160).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  };

  const recipient = like('recipient');
  if (recipient) {
    filter.recipients = { $regex: recipient, $options: 'i' };
  }
  const subject = like('subject');
  if (subject) {
    filter.subject = { $regex: subject, $options: 'i' };
  }
  const template = like('template');
  if (template) {
    filter.template = { $regex: template, $options: 'i' };
  }
  const messageStream = like('messageStream');
  if (messageStream) {
    filter.messageStream = { $regex: messageStream, $options: 'i' };
  }
  const tag = like('tag');
  if (tag) {
    filter.tags = { $regex: tag, $options: 'i' };
  }
  const status = typeof query.status === 'string' ? query.status.trim().toLowerCase() : '';
  if (status === 'sent') {
    Object.assign(filter, {
      status: 'sent',
      provider: 'postmark',
      postmarkMessageId: { $exists: true, $nin: [null, ''] },
    });
  } else if (status === 'outbox') {
    filter.$or = [{ status: 'outbox' }, { status: 'sent', provider: 'outbox' }];
  } else if (status === 'unknown') {
    filter.$or = [
      { status: 'unknown' },
      { status: 'sent', provider: { $nin: ['postmark', 'outbox'] } },
      {
        status: 'sent',
        provider: 'postmark',
        $or: [
          { postmarkMessageId: { $exists: false } },
          { postmarkMessageId: { $in: [null, ''] } },
        ],
      },
    ];
  } else if (status && STATUS_VALUES.has(status)) {
    filter.status = status;
  }
  const dateFilter = emailDateFilter(query);
  if (Object.keys(dateFilter).length > 0) {
    filter.createdAt = dateFilter;
  }
  return filter;
}

async function listLogs(query = {}) {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const requestedLimit = parseInt(query.limit, 10) || 25;
  const limit = Math.min(Math.max(requestedLimit, 1), 100);
  const skip = (page - 1) * limit;
  const filter = buildFilter(query);
  const [items, total] = await Promise.all([
    dbUnified.findWithOptions(COLLECTION, filter, { sort: { createdAt: -1 }, skip, limit }),
    dbUnified.count(COLLECTION, filter),
  ]);
  return {
    items: items.map(item => toPublicLog(item, false)),
    pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
  };
}

async function getLog(id) {
  const log = await dbUnified.findOne(COLLECTION, { id: String(id || '') }, STRICT);
  return toPublicLog(log, true);
}

async function getSummary() {
  // Previously loaded the entire email_logs collection into memory on every
  // dashboard request to compute counts by hand. Delegates to dbUnified's
  // aggregation pipeline instead — a real database-side aggregation on
  // MongoDB, and an equivalent in-memory computation on the local-store
  // fallback (dev/test only, where the collection is small by construction).
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const cutoff24h = new Date(now - dayMs).toISOString();
  const cutoff7d = new Date(now - 7 * dayMs).toISOString();

  const [
    statusGroups,
    last24hResult,
    last7dResult,
    totalResult,
    lastWebhookResult,
    standaloneWebhookResult,
    acceptedSent,
    legacyOutbox,
  ] = await Promise.all([
    dbUnified.aggregate(COLLECTION, [{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    dbUnified.aggregate(COLLECTION, [
      { $match: { createdAt: { $gte: cutoff24h } } },
      { $count: 'count' },
    ]),
    dbUnified.aggregate(COLLECTION, [
      { $match: { createdAt: { $gte: cutoff7d } } },
      { $count: 'count' },
    ]),
    dbUnified.aggregate(COLLECTION, [{ $count: 'count' }]),
    dbUnified.aggregate(COLLECTION, [
      { $match: { lastEventReceivedAt: { $exists: true, $ne: null } } },
      { $sort: { lastEventReceivedAt: -1 } },
      { $limit: 1 },
      { $project: { lastEventReceivedAt: 1 } },
    ]),
    dbUnified.aggregate('email_webhook_receipts', [
      { $match: { lastReceivedAt: { $exists: true, $ne: null } } },
      { $sort: { lastReceivedAt: -1 } },
      { $limit: 1 },
      { $project: { lastReceivedAt: 1 } },
    ]),
    dbUnified.aggregate(COLLECTION, [
      {
        $match: {
          status: 'sent',
          provider: 'postmark',
          postmarkMessageId: { $exists: true, $nin: [null, ''] },
        },
      },
      { $count: 'count' },
    ]),
    dbUnified.aggregate(COLLECTION, [
      { $match: { status: 'sent', provider: 'outbox' } },
      { $count: 'count' },
    ]),
  ]);

  const summary = {
    sent: 0,
    outbox: 0,
    queued: 0,
    unknown: 0,
    failed: 0,
    delivered: 0,
    bounced: 0,
    opened: 0,
    clicked: 0,
    complained: 0,
    suppressed: 0,
    last24h: last24hResult[0]?.count || 0,
    last7d: last7dResult[0]?.count || 0,
  };
  for (const group of statusGroups) {
    if (Object.prototype.hasOwnProperty.call(summary, group._id)) {
      summary[group._id] = group.count;
    }
  }

  const accepted = acceptedSent[0]?.count || 0;
  const historicalOutbox = legacyOutbox[0]?.count || 0;
  summary.unknown += Math.max(0, summary.sent - accepted - historicalOutbox);
  summary.outbox += historicalOutbox;
  summary.sent = accepted;
  const total = totalResult[0]?.count || 0;
  const bounceRate = total > 0 ? Math.round((summary.bounced / total) * 10000) / 100 : 0;
  const complaintRate = total > 0 ? Math.round((summary.complained / total) * 10000) / 100 : 0;
  const lastWebhookAt =
    [lastWebhookResult[0]?.lastEventReceivedAt, standaloneWebhookResult[0]?.lastReceivedAt]
      .filter(Boolean)
      .sort()
      .at(-1) || null;

  return { summary, total, bounceRate, complaintRate, lastWebhookAt };
}

function mapPostmarkEventToStatus(type) {
  switch (type) {
    case 'Delivered':
      return 'delivered';
    case 'Opened':
      return 'opened';
    case 'LinkClicked':
      return 'clicked';
    case 'Bounced':
      return 'bounced';
    case 'SpamComplaint':
      return 'complained';
    case 'SubscriptionChanged':
      return 'suppressed';
    default:
      return 'unknown';
  }
}

function normaliseEventTimestamp(value, receivedAt) {
  const parsed = Date.parse(value || '');
  return Number.isNaN(parsed)
    ? { timestamp: receivedAt, timestampSource: 'receipt' }
    : { timestamp: new Date(parsed).toISOString(), timestampSource: 'provider' };
}

function summariseWebhookEvent(payload = {}) {
  const type = payload.RecordType || payload.Type || 'Unknown';
  if (type === 'Bounced') {
    return 'Bounce event received';
  }
  if (type === 'LinkClicked') {
    return 'Link click event received';
  }
  return `${type} event received`;
}

// Stable event identity without retaining raw webhook content or tracking
// URLs. Distinct opens/clicks with separate provider timestamps or metadata
// stay separate; identical redeliveries fold into the durable receipt.
function canonical(value) {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical(value[key])])
    );
  }
  return value;
}

function webhookEventKey(payload) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(payload)))
    .digest('hex');
}

const STATUS_RANK = {
  unknown: 0,
  attempted: 1,
  queued: 1,
  sent: 2,
  delivered: 3,
  opened: 4,
  clicked: 5,
  failed: 6,
  bounced: 7,
  suppressed: 8,
  complained: 9,
};

function buildWebhookEvidence(payload) {
  const type = payload.RecordType || payload.Type || 'Unknown';
  const receivedAt = nowIso();
  const messageId = payload.MessageID || payload.MessageId || payload.MessageIDRaw;
  const providerTimestamp =
    payload.DeliveredAt ||
    payload.BouncedAt ||
    payload.ChangedAt ||
    payload.ReceivedAt ||
    payload.Timestamp;
  const eventKey = webhookEventKey(payload);
  const status =
    type === 'SubscriptionChanged' && payload.SuppressSending !== true
      ? 'unknown'
      : mapPostmarkEventToStatus(type);
  return {
    messageId,
    status,
    event: {
      eventKey,
      type,
      ...normaliseEventTimestamp(providerTimestamp, receivedAt),
      receivedAt,
      recipient: safeString(payload.Recipient || payload.Email, 320),
      summary: summariseWebhookEvent(payload),
      details: {
        recordType: type,
        tag: safeString(payload.Tag, 120),
        messageStream: safeString(payload.MessageStream, 120),
        bounceType: type === 'Bounced' ? safeString(payload.Type, 120) : null,
        suppressSending:
          type === 'SubscriptionChanged' && typeof payload.SuppressSending === 'boolean'
            ? payload.SuppressSending
            : null,
        bounceInactive:
          type === 'Bounced' && typeof payload.Inactive === 'boolean' ? payload.Inactive : null,
      },
    },
  };
}

async function appendWebhookEvent(payload = {}) {
  const { messageId, status, event } = buildWebhookEvidence(payload);
  if (!messageId) {
    return { matched: false, reason: 'missing_message_id' };
  }
  // Lock before reading and retain event/status together. No successful
  // acknowledgement without a confirmed durable write or known duplicate.
  const receipt = await dbUnified.withTransaction(
    async () => {
      const existing = await dbUnified.findOne(
        COLLECTION,
        { postmarkMessageId: messageId },
        STRICT
      );
      if (!existing) {
        return { matched: false, reason: 'unknown_message_id' };
      }
      const previous = Array.isArray(existing.events) ? existing.events : [];
      if (previous.some(item => item.eventKey === event.eventKey)) {
        if (!existing.lastEventReceivedAt || event.receivedAt > existing.lastEventReceivedAt) {
          const saved = await dbUnified.updateOne(
            COLLECTION,
            { id: existing.id },
            { $set: { lastEventReceivedAt: event.receivedAt, updatedAt: event.receivedAt } },
            STRICT
          );
          if (saved !== true) {
            throw new Error('Duplicate callback receipt time could not be recorded.');
          }
        }
        return { matched: true, id: existing.id, duplicate: true, recorded: true };
      }
      const eventAt = Date.parse(event.timestamp);
      const previousLast = Date.parse(existing.lastEventAt || '');
      const newest = !Number.isFinite(previousLast) || eventAt >= previousLast;
      const oldRank = STATUS_RANK[existing.status] || 0;
      const newRank = STATUS_RANK[status] || 0;
      const previousStatusAt = Date.parse(existing.statusEventAt || existing.lastEventAt || '');
      const statusAdvanced =
        status !== 'unknown' &&
        (newRank > oldRank ||
          (newRank === oldRank &&
            (!Number.isFinite(previousStatusAt) || eventAt >= previousStatusAt)));
      const updates = {
        events: [...previous, event],
        lastEventReceivedAt: [existing.lastEventReceivedAt, event.receivedAt]
          .filter(Boolean)
          .sort()
          .at(-1),
        ...(newest
          ? {
              lastEventAt: event.timestamp,
              lastEventType: event.type,
              lastEventTimeSource: event.timestampSource,
              lastEventReceiptAt: event.receivedAt,
            }
          : {}),
        ...(statusAdvanced
          ? { status, statusEventAt: event.timestamp, statusEventTimeSource: event.timestampSource }
          : {}),
        updatedAt: nowIso(),
      };
      const saved = await dbUnified.updateOne(
        COLLECTION,
        { id: existing.id },
        { $set: updates },
        STRICT
      );
      if (saved !== true) {
        throw new Error('Email delivery event could not be recorded.');
      }
      return { matched: true, id: existing.id, recorded: true };
    },
    { requireRollback: true, lockCollections: [COLLECTION] }
  );
  return receipt;
}

// Subscription status callbacks may have no MessageID at all. Persist their
// safe evidence before acknowledging, not the raw provider payload.
async function recordStandaloneEvent(payload = {}) {
  const { event } = buildWebhookEvidence(payload);
  const id = `postmark:${event.eventKey}`;
  const receipt = await dbUnified.withTransaction(
    async () => {
      const result = await dbUnified.insertIfAbsent(
        'email_webhook_receipts',
        { id },
        { id, ...event, lastReceivedAt: event.receivedAt, state: 'standalone' }
      );
      const stored = await dbUnified.findOne('email_webhook_receipts', { id }, STRICT);
      if (result?.document?.id !== id || stored?.eventKey !== event.eventKey) {
        throw new Error('Standalone email event could not be recorded.');
      }
      if (
        !result.inserted &&
        (!stored.lastReceivedAt || event.receivedAt > stored.lastReceivedAt)
      ) {
        const saved = await dbUnified.updateOne(
          'email_webhook_receipts',
          { id },
          { $set: { lastReceivedAt: event.receivedAt } },
          STRICT
        );
        if (saved !== true) {
          throw new Error('Standalone duplicate receipt could not be recorded.');
        }
      }
      return { recorded: true, duplicate: !result.inserted };
    },
    { requireRollback: true, lockCollections: ['email_webhook_receipts'] }
  );
  return receipt;
}

module.exports = {
  COLLECTION,
  createAttempt,
  updateStatus,
  listLogs,
  getLog,
  getSummary,
  webhookEventKey,
  appendWebhookEvent,
  recordStandaloneEvent,
  normaliseRecipients,
  normaliseTags,
  summariseTemplateData,
  toPublicLog,
};

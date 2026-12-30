'use strict';

const db = require('../db-unified');
const community = require('./community.service');
const { stripHtml } = require('./contentSanitizer');
const { COLLECTIONS: C, LIMITS } = require('../models/CommunityContent');

const strict = { throwOnError: true };
const find = (collection, filter) => db.findOne(collection, filter, strict);
const all = (collection, filter) => db.find(collection, filter, strict);
const states = new Set(['hide', 'remove', 'quarantine', 'archive']);
const restrictionPrefix = 'cnotif_restrict_';
const historyLimit = 50;

function stop(status, message) {
  throw Object.assign(new Error(message), { appealStatus: status });
}

function clean(value, min, max, message) {
  const text = typeof value === 'string' ? stripHtml(value).trim() : '';
  if (text.length < min || text.length > max) {
    stop(400, message);
  }
  return text;
}

function noticeView(notice) {
  return { id: notice.id, title: notice.title, reason: notice.message, date: notice.createdAt };
}

function ownAppeal(appeal) {
  return {
    id: appeal.id,
    notice: appeal.notice || null,
    message: appeal.message,
    status: appeal.status,
    decisionReason: appeal.decisionReason || null,
    createdAt: appeal.createdAt,
    resolvedAt: appeal.resolvedAt || null,
  };
}

function byDate(a, b) {
  return new Date(b.createdAt) - new Date(a.createdAt);
}

function isLinkedNotice(notice) {
  return (
    typeof notice.id === 'string' &&
    (notice.id.startsWith(restrictionPrefix) || Boolean(notice.metadata?.appealActionId))
  );
}

async function memberView(userId) {
  const [notices, appeals] = await Promise.all([
    all('notifications', { userId, type: 'community_moderation' }),
    all(C.appeals, { userId }),
  ]);
  const used = new Set(appeals.map(item => item.notice?.id));
  const recent = notices
    .filter(item => isLinkedNotice(item) && !used.has(item.id))
    .sort(byDate)
    .slice(0, historyLimit);
  const actionIds = recent.map(item => item.metadata?.appealActionId).filter(Boolean);
  const decisions = actionIds.length
    ? await all(C.moderationActions, { id: { $in: actionIds } })
    : [];
  const supported = new Set(
    decisions.filter(item => canLinkAction(item.action)).map(item => item.id)
  );
  return {
    notices: recent
      .filter(
        item =>
          item.id.startsWith(restrictionPrefix) || supported.has(item.metadata?.appealActionId)
      )
      .map(noticeView),
    appeals: appeals.sort(byDate).slice(0, historyLimit).map(ownAppeal),
  };
}

// Build the decision reference only from an existing notice owned by the
// appellant and the original, server-written decision. Never use a member-supplied target ID.
async function originalDecision(notice, userId) {
  if (notice.id.startsWith(restrictionPrefix)) {
    const restriction = await find(C.restrictions, {
      id: notice.id.slice(restrictionPrefix.length),
      userId,
      selfApplied: false,
    });
    if (restriction?.createdBy) {
      return {
        kind: 'restriction',
        id: restriction.id,
        action: restriction.type,
        actor: restriction.createdBy,
      };
    }
  } else if (notice.metadata?.appealActionId) {
    const entry = await find(C.moderationActions, { id: notice.metadata.appealActionId });
    if (
      entry &&
      ['discussion', 'reply'].includes(entry.targetType) &&
      canLinkAction(entry.action) &&
      entry.moderatorId
    ) {
      const source = {
        kind: entry.targetType,
        id: entry.targetId,
        action: entry.action,
        actor: entry.moderatorId,
        auditId: entry.id,
      };
      if (await sourceRecord(source, userId)) {
        return source;
      }
    }
  }
  stop(409, 'This decision needs a manual check. Please use the support link.');
}

function sourceRecord(source, userId) {
  if (source?.kind === 'restriction') {
    return find(C.restrictions, { id: source.id, userId, selfApplied: false });
  }
  if (!source || !['discussion', 'reply'].includes(source.kind) || !canLinkAction(source.action)) {
    return null;
  }
  return find(source.kind === 'discussion' ? C.discussions : C.replies, {
    id: source.id,
    authorId: userId,
  });
}

const locks = [
  C.appeals,
  C.restrictions,
  C.discussions,
  C.replies,
  C.moderationActions,
  'notifications',
];
const atomic = (work, lockCollections = locks) =>
  db.withTransaction(work, { requireRollback: true, lockCollections });

async function submit(userId, body) {
  const message = clean(
    body.message,
    20,
    LIMITS.APPEAL_MAX,
    'Explain your appeal in 20 to 1,500 characters.'
  );
  const noticeId = clean(body.noticeId, 1, 240, 'Choose the decision you want reviewed.');
  return atomic(async () => {
    const notice = await find('notifications', {
      id: noticeId,
      userId,
      type: 'community_moderation',
    });
    if (!notice) {
      stop(404, 'That moderation notice is not available.');
    }
    const prior = await find(C.appeals, { userId, 'notice.id': notice.id });
    if (prior) {
      if (prior.message !== message) {
        stop(409, 'An appeal has already been filed for this decision.');
      }
      return { appeal: ownAppeal(prior), created: false };
    }
    const source = await originalDecision(notice, userId);
    const appeal = {
      id: community.createRecordId('cappeal'),
      userId,
      source,
      notice: noticeView(notice),
      targetType: source.kind,
      targetId: source.id,
      message,
      status: 'open',
      decisionReason: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    if (!(await db.insertOne(C.appeals, appeal, strict))) {
      throw Error('Appeal was not saved');
    }
    return { appeal: ownAppeal(appeal), created: true };
  }, [C.appeals]);
}

function restrictionActive(record) {
  const expires = Date.parse(record.expiresAt);
  return record.active !== false && (!Number.isFinite(expires) || expires > Date.now());
}

function reversed(source, record) {
  if (source.kind === 'restriction') {
    return !restrictionActive(record);
  }
  if (source.action === 'lock') {
    return record.locked === false;
  }
  return states.has(source.action) && record.state === 'published';
}

async function review(id, reviewerId) {
  const appeal = await find(C.appeals, { id });
  if (!appeal) {
    stop(404, 'Appeal not found.');
  }
  const record = await sourceRecord(appeal.source, appeal.userId);
  const context = record
    ? {
        kind: appeal.source.kind,
        id: appeal.source.id,
        action: appeal.source.action,
        originalReviewer: appeal.source.actor,
        auditId: appeal.source.auditId || null,
        state:
          appeal.source.kind === 'restriction'
            ? restrictionActive(record)
              ? 'Active'
              : 'Inactive'
            : record.state,
        text: String(record.bodyText || record.title || record.publicReason || '').slice(0, 1200),
        reversed: reversed(appeal.source, record),
      }
    : null;
  return {
    appeal: ownAppeal(appeal),
    context,
    independent: Boolean(
      appeal.source?.actor && appeal.source.actor !== reviewerId && appeal.userId !== reviewerId
    ),
  };
}

async function remedy(appeal, record, reviewer, lift) {
  const source = appeal.source;
  if (reversed(source, record)) {
    return 'already_reversed';
  }
  if (source.kind !== 'restriction') {
    stop(
      409,
      'Review and reverse the original content action separately before closing this appeal.'
    );
  }
  if (lift !== true) {
    stop(409, 'Explicitly choose to lift the linked restriction, or leave the appeal open.');
  }
  const changed = await db.updateOne(
    C.restrictions,
    {
      id: source.id,
      userId: appeal.userId,
      selfApplied: false,
      createdBy: source.actor,
      active: true,
    },
    { $set: { active: false, liftedBy: reviewer.id, liftedAt: new Date().toISOString() } },
    strict
  );
  if (!changed) {
    stop(409, 'The restriction changed. Reload the case.');
  }
  return 'restriction_lifted';
}

async function resolve(id, reviewer, body) {
  return atomic(async () => {
    const appeal = await find(C.appeals, { id });
    if (!appeal) {
      stop(404, 'Appeal not found.');
    }
    const status = body.status;
    if (!['upheld', 'overturned'].includes(status)) {
      stop(400, 'Choose a final decision.');
    }
    const reason = clean(
      body.decisionReason,
      10,
      1000,
      'Give the member a reason in 10 to 1,000 characters.'
    );
    if (appeal.status !== 'open') {
      if (
        appeal.status === status &&
        appeal.resolvedBy === reviewer.id &&
        appeal.decisionReason === reason
      ) {
        return ownAppeal(appeal);
      }
      stop(409, 'This appeal has already been decided.');
    }
    const source = appeal.source;
    const record = await sourceRecord(source, appeal.userId);
    if (!record || !source?.actor) {
      stop(409, 'This decision cannot be verified here. Leave the case open for manual review.');
    }
    if (reviewer.id === source.actor || reviewer.id === appeal.userId) {
      stop(409, 'Another senior moderator must review this appeal.');
    }
    const result =
      status === 'overturned'
        ? await remedy(appeal, record, reviewer, body.liftRestriction)
        : 'none';
    const update = {
      status,
      decisionReason: reason,
      resolvedBy: reviewer.id,
      resolvedAt: new Date().toISOString(),
      remedy: result,
    };
    if (!(await db.updateOne(C.appeals, { id, status: 'open' }, { $set: update }, strict))) {
      stop(409, 'The appeal changed. Reload the case.');
    }
    await community.recordModerationAction(
      {
        action: `appeal_${status}`,
        targetType: 'appeal',
        targetId: id,
        moderatorId: reviewer.id,
        moderatorHandle: reviewer.handle,
        // Ordinary moderators can read this audit, but not the senior case or member-facing reason.
        note: result,
      },
      { required: true }
    );
    if (
      !(await community.createNotification(
        {
          id: `cnotif_appeal_${id}`,
          userId: appeal.userId,
          type: 'community_appeal_outcome',
          title:
            status === 'overturned' ? 'Your appeal was successful' : 'The original decision stands',
          message: reason,
          actionUrl: '/community/help#appeals',
          actionText: 'View your appeal',
          icon: '⚖️',
          priority: 'high',
        },
        { required: true }
      ))
    ) {
      throw Error('Appeal outcome notice was not recorded');
    }
    return ownAppeal({ ...appeal, ...update });
  });
}

function canLinkAction(action) {
  return states.has(action) || action === 'lock';
}

module.exports = { memberView, submit, review, resolve, canLinkAction };

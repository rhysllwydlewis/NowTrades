'use strict';

const db = require('../db-unified');
const community = require('./community.service');
const {
  COLLECTIONS: C,
  REACTIONS,
  REACTION_KEYS,
  COUNTABLE_STATES,
} = require('../models/CommunityContent');

const strict = { throwOnError: true };
const find = (collection, filter) => db.findOne(collection, filter, strict);
const all = (collection, filter) => db.find(collection, filter, strict);
const update = community.setConfirmed;
const atomic = (work, lockCollections = [C.categories, C.discussions, C.replies]) =>
  db.withTransaction(work, { lockCollections });

const problem = (status, message) => Object.assign(new Error(message), { communityStatus: status });
function reject(status, message) {
  throw problem(status, message);
}

function thread(stableId) {
  const key = String(stableId || '').trim();
  return /^[a-f0-9]{6,32}$/i.test(key) ? find(C.discussions, { stableId: key }) : null;
}

async function add(collection, prefix, filter, fields = {}) {
  return (
    await db.insertIfAbsent(collection, filter, {
      id: community.createRecordId(prefix),
      ...filter,
      ...fields,
      createdAt: new Date().toISOString(),
    })
  ).inserted;
}

function remove(collection, filter) {
  return db.deleteOne(collection, filter, strict);
}

// A transition removes one previously credited contribution, never creating
// a negative reputation figure for legacy records with incomplete statistics.
async function changeStat(userId, name, delta) {
  if (!userId) {
    return;
  }
  if (delta > 0) {
    await community.bumpUserStats(userId, { [name]: delta });
    return;
  }
  // Compare against a positive balance, not a stale value. The condition
  // and decrement run under the database's row lock, so a simultaneous
  // credit cannot make the withdrawal falsely return success.
  const changed = await db.updateOne(
    C.userStats,
    { userId, [name]: { $gte: 1 } },
    { $inc: { [name]: -1 } },
    strict
  );
  if (!changed && Number((await find(C.userStats, { userId }))?.[name]) >= 1) {
    throw Error('Community contribution could not be reversed.');
  }
}

function reaction(replyId, userId, key, enabled) {
  if (!REACTION_KEYS.includes(key)) {
    return Promise.reject(problem(400, 'Unknown reaction'));
  }
  return atomic(async () => {
    const reply = await find(C.replies, { id: replyId });
    const parent = await community.publicReplyParent(reply);
    if (enabled && !parent) {
      reject(404, 'Post not found');
    }
    if (
      enabled &&
      !community.canParticipateInThread(parent, await community.categoryForDiscussion(parent))
    ) {
      reject(409, 'Discussion is no longer accepting reactions.');
    }
    if (enabled && reply.authorId === userId) {
      reject(400, 'You cannot react to your own post.');
    }
    const filter = { targetId: replyId, userId, reaction: key };
    const changed = enabled
      ? await add(C.reactions, 'creact', filter, {
          targetType: 'reply',
          discussionId: reply.discussionId,
        })
      : await remove(C.reactions, filter);
    if (changed && reply && REACTIONS.find(entry => entry.key === key)?.countsTowardsReputation) {
      await changeStat(reply.authorId, 'helpfulVotesReceived', enabled ? 1 : -1);
    }
    // A member can retract their own earlier reaction after moderation. Keep
    // stored totals accurate for a later restoration without revealing them.
    if (!reply || (!parent && !changed)) {
      return { reactions: {}, mine: null };
    }
    const rows = await all(C.reactions, { targetId: replyId });
    const counts = Object.create(null);
    for (const item of rows) {
      if (REACTION_KEYS.includes(item.reaction)) {
        counts[item.reaction] = (counts[item.reaction] || 0) + 1;
      }
    }
    if (changed) {
      await update(C.replies, { id: replyId }, { reactionCounts: counts });
      await community.recalculateDiscussionCounters(reply.discussionId);
    }
    return parent ? { reactions: counts, mine: enabled ? key : null } : { reactions: {}, mine: null };
  });
}

function preference(stableId, userId, type, enabled) {
  return atomic(async () => {
    const item = await thread(stableId);
    if (!item || (enabled && !(await community.isPublicThread(item)))) {
      reject(404, 'Discussion not found');
    }
    const save = type === 'save';
    const table = save ? C.bookmarks : C.follows;
    const key = save
      ? { userId, discussionId: item.id }
      : { userId, targetType: 'discussion', targetId: item.id };
    const changed = enabled
      ? await add(table, save ? 'cbook' : 'cfollow', key)
      : await remove(table, key);
    if (save && changed) {
      await update(
        C.discussions,
        { id: item.id },
        { saveCount: (await all(table, { discussionId: item.id })).length }
      );
    }
    return save ? { saved: enabled } : { following: enabled };
  });
}

function categoryFollow(id, userId, enabled) {
  return atomic(async () => {
    const category = await find(C.categories, { id });
    if (enabled && (!category || !community.categoryIsPublic(category))) {
      reject(404, 'Category not found');
    }
    const key = { userId, targetType: 'category', targetId: id };
    const changed = enabled ? await add(C.follows, 'cfollow', key) : await remove(C.follows, key);
    let count = Number(category?.followerCount || 0);
    if (changed && category) {
      count = (await all(C.follows, { targetType: 'category', targetId: id })).length;
      await update(C.categories, { id }, { followerCount: count });
    }
    return enabled ? { following: true, followerCount: count } : { following: false };
  }, [C.categories]);
}

function vote(stableId, userId, optionId) {
  return atomic(async () => {
    const item = await thread(stableId);
    if (!(await community.isPublicThread(item)) || !item.poll) {
      reject(404, 'Poll not found');
    }
    if (!community.canParticipateInThread(item, await community.categoryForDiscussion(item))) {
      reject(409, 'This poll is closed.');
    }
    if (!item.poll.options.some(o => o.id === optionId)) {
      reject(400, 'Unknown poll option');
    }
    if (!(await add(C.pollVotes, 'cpoll', { discussionId: item.id, userId }, { optionId }))) {
      reject(409, 'You have already voted in this poll.');
    }
    const rows = await all(C.pollVotes, { discussionId: item.id });
    const tally = new Map();
    for (const row of rows) {
      tally.set(row.optionId, (tally.get(row.optionId) || 0) + 1);
    }
    const poll = {
      ...item.poll,
      options: item.poll.options.map(o => ({ ...o, votes: tally.get(o.id) || 0 })),
      totalVotes: rows.length,
    };
    await update(C.discussions, { id: item.id }, { poll });
    return { poll, myVote: optionId };
  });
}

function helpful(stableId, actor, replyId) {
  return atomic(async () => {
    const item = await thread(stableId);
    if (!(await community.isPublicThread(item))) {
      reject(404, 'Discussion not found');
    }
    if (item.authorId !== actor.id && !community.isModerator(actor)) {
      reject(403, 'Only the person who started this discussion can mark a helpful answer.');
    }
    const next = replyId && (await find(C.replies, { id: replyId }));
    if (
      replyId &&
      (!next || next.discussionId !== item.id || !COUNTABLE_STATES.includes(next.state))
    ) {
      reject(400, 'That reply cannot be marked as the answer.');
    }
    const result = { solved: Boolean(replyId), helpfulAnswerId: replyId };
    if ((item.helpfulAnswerId || null) === replyId) {
      return result;
    }
    const old =
      item.helpfulAnswerId &&
      (await find(C.replies, { id: item.helpfulAnswerId, discussionId: item.id }));
    if (old) {
      await update(C.replies, { id: old.id }, { isHelpfulAnswer: false });
      await changeStat(old.authorId, 'helpfulAnswers', -1);
    }
    if (next) {
      await update(C.replies, { id: replyId }, { isHelpfulAnswer: true });
      await changeStat(next.authorId, 'helpfulAnswers', 1);
    }
    await update(
      C.discussions,
      { id: item.id },
      { helpfulAnswerId: replyId, solvedAt: replyId ? new Date().toISOString() : null }
    );
    return result;
  });
}

function official(stableId, actor, replyId, enabled) {
  if (!community.isModerator(actor)) {
    return Promise.reject(problem(403, 'Only the NowTrades team can mark official answers.'));
  }
  if (typeof enabled !== 'boolean') {
    return Promise.reject(problem(400, 'Choose whether this is an official answer.'));
  }
  return atomic(async () => {
    const item = await thread(stableId);
    if (!(await community.isPublicThread(item))) {
      reject(404, 'Discussion not found');
    }
    const reply = await find(C.replies, { id: replyId, discussionId: item.id });
    if (!reply || !COUNTABLE_STATES.includes(reply.state)) {
      reject(400, 'That reply is not part of this discussion.');
    }
    if (Boolean(reply.isOfficialAnswer) === enabled) {
      return {
        officialAnswer: enabled,
        verifiedAt: enabled ? reply.officialAnswerVerifiedAt || null : null,
      };
    }
    const verifiedAt = enabled ? new Date().toISOString() : null;
    await update(
      C.replies,
      { id: replyId },
      {
        isOfficialAnswer: enabled,
        officialAnswerVerifiedAt: verifiedAt,
        officialAnswerBy: enabled ? actor.id : null,
      }
    );
    await changeStat(reply.authorId, 'officialAnswers', enabled ? 1 : -1);
    await community.recalculateDiscussionCounters(item.id);
    await community.recordModerationAction(
      {
        action: enabled ? 'approve' : 'restore',
        targetType: 'reply',
        targetId: replyId,
        moderatorId: actor.id,
        reason: enabled ? 'official_answer_marked' : 'official_answer_cleared',
      },
      { required: true }
    );
    if (enabled && item.authorId !== actor.id) {
      await community.createNotification({
        id: `cnotif_official_${replyId}`,
        userId: item.authorId,
        type: 'community_official_answer',
        context: {
          actorId: actor.id,
          discussion: item,
          categoryId: (await community.categoryForDiscussion(item))?.id,
        },
        title: 'An official NowTrades answer has been added',
        message: item.title,
        actionUrl: `${community.discussionPath(item)}#reply-${replyId}`,
        icon: '✅',
      });
    }
    return { officialAnswer: enabled, verifiedAt };
  });
}

module.exports = { reaction, preference, categoryFollow, vote, helpful, official };

'use strict';

const { createHash } = require('crypto');
const { ObjectId } = require('mongodb');

const MAX_CASE_TEXT = 3000;
const MAX_EXCERPT = 1000;

const bounded = (value, max = MAX_EXCERPT) =>
  typeof value === 'string' ? value.trim().slice(0, max) : undefined;

function reference(value) {
  if (value instanceof ObjectId) {
    return value.toHexString();
  }
  if (typeof value === 'string' && /^[a-z0-9._:-]{1,160}$/i.test(value)) {
    return value;
  }
  return undefined;
}

function opaquePhotoReference(value) {
  return `photo-ref:${createHash('sha256').update(value).digest('hex')}`;
}

function occurredAt(value) {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    return undefined;
  }
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function compact(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

// Explicit, scalar per-type evidence. Account credentials, arbitrary nested
// objects, private files/links, conversation metadata and message bodies are
// never copied to newly created reports.
function targetEvidence(type, raw = {}) {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const targetId = reference(raw.id) || reference(raw._id);
  switch (type) {
    case 'supplier':
      return compact({
        id: targetId,
        name: bounded(raw.name || raw.company, 160),
        category: bounded(raw.category, 120),
        description: bounded(raw.description_short || raw.description),
      });
    case 'review':
      return compact({
        id: targetId,
        supplierId: reference(raw.supplierId),
        authorId: reference(raw.authorId || raw.userId || raw.customerId),
        rating: Number.isFinite(raw.rating) ? raw.rating : undefined,
        title: bounded(raw.title, 160),
        text: bounded(raw.text || raw.comment || raw.review || raw.content),
        createdAt: occurredAt(raw.createdAt),
      });
    case 'message':
      return compact({
        id: targetId,
        senderId: reference(raw.senderId || raw.fromUserId),
        conversationId: reference(raw.conversationId || raw.threadId),
        messageType: bounded(raw.messageType || raw.type, 40),
        createdAt: occurredAt(raw.createdAt || raw.sentAt),
        attachmentCount: Array.isArray(raw.attachments)
          ? raw.attachments.length
          : Number.isInteger(raw.attachmentCount) && raw.attachmentCount >= 0
            ? raw.attachmentCount
            : undefined,
      });
    case 'user':
      return compact({
        id: targetId,
        name: bounded(raw.displayName || raw.name, 160),
        role: bounded(raw.role, 40),
      });
    case 'photo':
      return compact({
        supplierId: reference(raw.supplierId),
        photoId: reference(raw.photoId || raw.id),
        caption: bounded(raw.caption || raw.alt, 240),
        createdAt: occurredAt(raw.createdAt),
      });
    default:
      return {};
  }
}

// Queue and action receipts deliberately have no case narrative, contact
// addresses, underlying target snapshot, or full moderator notes.
const reportTypes = new Set(['supplier', 'review', 'message', 'user', 'photo']);
const reportReasons = new Set([
  'spam',
  'inappropriate_content',
  'harassment',
  'false_information',
  'copyright_violation',
  'other',
]);
const reportStatuses = new Set(['pending', 'reviewing', 'resolved', 'dismissed', 'open']);
const reportResolutions = new Set(['valid', 'invalid', 'duplicate']);

function reportSummary(report) {
  return compact({
    id: reference(report.id),
    type: reportTypes.has(report.type) ? report.type : 'unknown',
    reason: reportReasons.has(report.reason) ? report.reason : 'other',
    reportedBy: reference(report.reportedBy),
    status: reportStatuses.has(report.status) ? report.status : 'unknown',
    resolution: reportResolutions.has(report.resolution) ? report.resolution : undefined,
    resolvedBy: reference(report.resolvedBy),
    resolvedAt: occurredAt(report.resolvedAt),
    createdAt: occurredAt(report.createdAt),
    updatedAt: occurredAt(report.updatedAt),
  });
}

function reportDetail(report) {
  const targetRef =
    reference(report.targetId) ||
    (report.type === 'photo' && typeof report.targetId === 'string'
      ? opaquePhotoReference(report.targetId)
      : undefined);
  return compact({
    ...reportSummary(report),
    targetId: targetRef,
    targetData: targetEvidence(report.type, report.targetData),
    details: bounded(report.details, MAX_CASE_TEXT),
    action: bounded(report.action, 60),
    resolutionNotes: bounded(report.resolutionNotes, MAX_CASE_TEXT),
    reporterEmail: bounded(report.reporterEmail, 320),
  });
}

function messageExcerpt(raw) {
  return bounded(raw?.content || raw?.body || raw?.text || raw?.message);
}

module.exports = {
  MAX_CASE_TEXT,
  targetEvidence,
  reportSummary,
  reportDetail,
  messageExcerpt,
  reference,
  opaquePhotoReference,
};

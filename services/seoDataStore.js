/**
 * Shared data access for the SEO Insights dashboard collections.
 *
 * dbUnified.updateOne has no upsert option (it's a plain conditional
 * update), so every ingestion path needs the same find-then-write dance —
 * centralised here rather than repeated in each ingestion service.
 */

'use strict';

const { isDeepStrictEqual } = require('node:util');
const dbUnified = require('../db-unified');
const STRICT = { requireCurrent: true, throwOnError: true };
const {
  COLLECTIONS,
  SEO_SETTINGS_DOC_ID,
  DEFAULT_SEO_SETTINGS,
  normaliseKeyword,
  INGESTION_STATUS,
} = require('../models/SeoInsights');

async function upsertById(collectionName, id, fields) {
  const defined = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );
  const existing = await dbUnified.findOne(collectionName, { id }, STRICT);
  if (existing) {
    await dbUnified.updateOne(collectionName, { id }, { $set: defined }, STRICT);
  } else {
    await dbUnified.insertOne(collectionName, { id, ...defined }, STRICT);
  }
  const stored = await dbUnified.findOne(collectionName, { id }, STRICT);
  if (
    !stored ||
    stored.id !== id ||
    Object.entries(defined).some(([key, value]) => !isDeepStrictEqual(stored[key], value))
  ) {
    throw new Error('SEO data write could not be confirmed');
  }
  return stored;
}

async function recordIngestionStatus(source, status, extra = {}) {
  const lastRunAt = new Date().toISOString();
  const successEvidence =
    status === INGESTION_STATUS.success
      ? {
          lastSuccessAt: lastRunAt,
          lastSuccessVerified: true,
          lastSuccessRowsWritten: extra.rowsWritten ?? null,
          lastSuccessPeriodStart: extra.periodStart ?? null,
          lastSuccessPeriodEnd: extra.periodEnd ?? null,
          lastSuccessProperty: extra.property ?? null,
        }
      : {};
  // Preserve evidence on a legacy successful row when its next attempt is recorded.
  if (status !== INGESTION_STATUS.success) {
    const previous = await getIngestionStatus(source, STRICT);
    if (
      previous?.status === INGESTION_STATUS.success &&
      !previous.lastSuccessAt &&
      previous.lastRunAt
    ) {
      Object.assign(successEvidence, {
        lastSuccessAt: previous.lastRunAt,
        lastSuccessVerified: false,
        lastSuccessRowsWritten: previous.rowsWritten ?? null,
        lastSuccessPeriodStart: previous.periodStart ?? null,
        lastSuccessPeriodEnd: previous.periodEnd ?? null,
        lastSuccessProperty: previous.property ?? null,
      });
    }
  }
  return upsertById(COLLECTIONS.seoIngestionStatus, source, {
    status,
    lastRunAt,
    ...extra,
    ...successEvidence,
  });
}

// A confirmed batch and its successful receipt commit together. A failed or
// interrupted replacement must not erase the previous confirmed snapshot or
// manufacture a success count. Never call an external source inside this work.
async function persistIngestionBatch(source, collection, metadata, work) {
  await recordIngestionStatus(source, INGESTION_STATUS.running, { ...metadata, lastError: null });
  try {
    return await dbUnified.withTransaction(
      async () => {
        const written = await work();
        if (!Number.isSafeInteger(written) || written < 0) {
          throw new Error('SEO ingestion count could not be confirmed');
        }
        await recordIngestionStatus(source, INGESTION_STATUS.success, {
          ...metadata,
          lastError: null,
          rowsWritten: written,
        });
        return written;
      },
      { requireRollback: true, lockCollections: [collection, COLLECTIONS.seoIngestionStatus] }
    );
  } catch (error) {
    await recordIngestionStatus(source, INGESTION_STATUS.error, {
      ...metadata,
      lastError: error.message,
    });
    throw error;
  }
}

function getIngestionStatus(source, { requireCurrent = false } = {}) {
  return requireCurrent
    ? dbUnified.findOne(
        COLLECTIONS.seoIngestionStatus,
        { id: source },
        { requireCurrent: true, throwOnError: true }
      )
    : dbUnified.findOne(COLLECTIONS.seoIngestionStatus, { id: source });
}

function getAllIngestionStatus({ requireCurrent = false } = {}) {
  return requireCurrent
    ? dbUnified.find(
        COLLECTIONS.seoIngestionStatus,
        {},
        { requireCurrent: true, throwOnError: true }
      )
    : dbUnified.find(COLLECTIONS.seoIngestionStatus, {});
}

async function getSettings() {
  const existing = await dbUnified.findOne(COLLECTIONS.seoSettings, { id: SEO_SETTINGS_DOC_ID });
  return existing || DEFAULT_SEO_SETTINGS;
}

async function setSettings(fields) {
  return upsertById(COLLECTIONS.seoSettings, SEO_SETTINGS_DOC_ID, fields);
}

async function isNoiseKeyword(keyword) {
  const normalised = normaliseKeyword(keyword);
  const flagged = await dbUnified.findOne(COLLECTIONS.seoNoiseKeywords, { id: normalised });
  return Boolean(flagged);
}

function listNoiseKeywords() {
  return dbUnified.find(COLLECTIONS.seoNoiseKeywords, {});
}

async function markNoiseKeyword(keyword, { markedBy, reason } = {}) {
  const normalised = normaliseKeyword(keyword);
  if (!normalised) {
    return null;
  }
  await upsertById(COLLECTIONS.seoNoiseKeywords, normalised, {
    query: normalised,
    markedBy: markedBy || 'admin',
    reason: reason || null,
    markedAt: new Date().toISOString(),
  });
  return normalised;
}

async function unmarkNoiseKeyword(keyword) {
  const normalised = normaliseKeyword(keyword);
  await dbUnified.deleteOne(COLLECTIONS.seoNoiseKeywords, normalised);
  return normalised;
}

module.exports = {
  upsertById,
  recordIngestionStatus,
  persistIngestionBatch,
  getIngestionStatus,
  getAllIngestionStatus,
  getSettings,
  setSettings,
  isNoiseKeyword,
  listNoiseKeywords,
  markNoiseKeyword,
  unmarkNoiseKeyword,
};

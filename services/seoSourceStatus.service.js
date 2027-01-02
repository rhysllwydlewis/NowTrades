'use strict';

const { INGESTION_SOURCES } = require('../models/SeoInsights');
const DAY = 86400000;
const freshnessDays = Object.freeze({
  [INGESTION_SOURCES.gsc]: 7,
  [INGESTION_SOURCES.keywordPlannerApi]: 30,
  [INGESTION_SOURCES.keywordCsv]: 30,
});

function validTimestamp(value, now) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time <= now ? new Date(time).toISOString() : null;
}

function successfulReceipt(row, now = Date.now()) {
  const isSuccess = row?.status === 'success';
  const lastSuccessAt = validTimestamp(
    row?.lastSuccessAt ?? (isSuccess ? row.lastRunAt : null),
    now
  );
  if (!lastSuccessAt) {
    return null;
  }
  return {
    lastSuccessAt,
    verified: row.lastSuccessVerified === true,
    rowsWritten: row.lastSuccessRowsWritten ?? (isSuccess ? row.rowsWritten : null),
    periodStart: row.lastSuccessPeriodStart ?? (isSuccess ? row.periodStart : null),
    periodEnd: row.lastSuccessPeriodEnd ?? (isSuccess ? row.periodEnd : null),
    property: row.lastSuccessProperty ?? (isSuccess ? row.property : null),
  };
}

function attemptState(configured, receipt, last) {
  if (configured === false) {
    return 'not_configured';
  }
  if (receipt?.status === 'error') {
    return 'last_attempt_failed';
  }
  if (receipt?.status === 'running') {
    return 'running';
  }
  if (receipt && (receipt.status !== 'success' || !last)) {
    return 'unavailable';
  }
  return null;
}

function successfulState(id, last, scoped, now) {
  if (!last) {
    return 'never_synced';
  }
  if (!scoped) {
    return 'scope_unverified';
  }
  if (!last.verified) {
    return 'legacy_recorded';
  }
  const oldest = now - freshnessDays[id] * DAY;
  const periodEnd =
    id === INGESTION_SOURCES.gsc ? validTimestamp(last.periodEnd, now) : last.lastSuccessAt;
  return Date.parse(last.lastSuccessAt) < oldest || !periodEnd || Date.parse(periodEnd) < oldest
    ? 'stale'
    : 'fresh';
}

function confirmedRowsWritten(last) {
  return Number.isSafeInteger(last?.rowsWritten) && last.rowsWritten >= 0 ? last.rowsWritten : null;
}

function sourceAuthorization(id, last, scoped) {
  if (id === INGESTION_SOURCES.keywordCsv) {
    return 'not_applicable';
  }
  return last?.verified && scoped ? 'previous_success' : 'unverified';
}

function sourceStatus({ id, configured, receipt, property, now = Date.now() }) {
  const last = successfulReceipt(receipt, now);
  const scoped = id !== INGESTION_SOURCES.gsc || Boolean(property && last?.property === property);
  const lastAttemptAt = validTimestamp(receipt?.lastRunAt, now);
  const info = {
    id,
    configured,
    lastAttemptAt,
    lastSuccessAt: last?.lastSuccessAt ?? null,
    lastSuccessVerified: last?.verified === true,
    periodStart: last?.periodStart ?? null,
    periodEnd: last?.periodEnd ?? null,
    rowsWritten: confirmedRowsWritten(last),
    authorization: sourceAuthorization(id, last, scoped),
    freshnessDays: freshnessDays[id],
  };
  const state = attemptState(configured, receipt, last) ?? successfulState(id, last, scoped, now);
  return { ...info, state };
}

function describeSources({
  property,
  gscConfigured,
  googleAdsConfigured,
  ingestionStatus,
  now = Date.now(),
}) {
  const receipt = id => ingestionStatus.find(row => row?.id === id);
  return [
    sourceStatus({
      id: INGESTION_SOURCES.gsc,
      configured: gscConfigured,
      property,
      receipt: receipt(INGESTION_SOURCES.gsc),
      now,
    }),
    sourceStatus({
      id: INGESTION_SOURCES.keywordPlannerApi,
      configured: googleAdsConfigured,
      receipt: receipt(INGESTION_SOURCES.keywordPlannerApi),
      now,
    }),
    sourceStatus({
      id: INGESTION_SOURCES.keywordCsv,
      configured: true,
      receipt: receipt(INGESTION_SOURCES.keywordCsv),
      now,
    }),
  ];
}

module.exports = { describeSources, successfulReceipt };

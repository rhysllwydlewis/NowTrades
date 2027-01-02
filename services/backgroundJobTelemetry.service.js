'use strict';

const crypto = require('crypto');
const cronParser = require('cron-parser');
const { boundedCronExpression } = require('../utils/actionPromptCron');
const dbUnified = require('../db-unified');
const logger = require('../utils/logger');

const COLLECTION = 'background_job_runs';
const DEFAULT_HISTORY_LIMIT = 6;
const MAX_HISTORY_LIMIT = 20;
const MAX_ERROR_LENGTH = 500;
const SENSITIVE_KEY_PATTERN = /(?:token|secret|password|key)/i;

const JOB_KEYS = Object.freeze({
  SYSTEM_CHECKS: 'system-checks',
  ACTION_PROMPTS: 'action-prompts',
  DATE_MANAGEMENT: 'date-management',
  BADGE_EVALUATION: 'badge-evaluation',
  REVIEW_REQUEST_MAINTENANCE: 'review-request-maintenance',
  LOCATION_AUTO_PUBLISH: 'location-auto-publish',
  COMMUNITY_DIGEST: 'community-digest',
  CONTENT_REVIEW: 'content-review',
  NOTIFICATION_CLEANUP: 'notification-cleanup',
  VERIFICATION_REMINDER: 'verification-reminder',
  BROWSE_NUDGE: 'browse-nudge',
  NEWSLETTER_CADENCE: 'newsletter-cadence',
});

function envEnabled(name, defaultValue) {
  const configured = process.env[name];
  if (configured === undefined) {
    return defaultValue;
  }
  return configured !== 'false' && configured !== '0';
}

function safeDate(value) {
  if (!value) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toIso(value) {
  const date = safeDate(value);
  return date ? date.toISOString() : null;
}

function sanitizeError(value) {
  if (!value) {
    return null;
  }
  return String(value)
    .replace(/https?:\/\/[^\s]+/gi, '[url removed]')
    .replace(/((?:token|secret|password|key))=([^\s&]+)/gi, '$1=[redacted]')
    .trim()
    .slice(0, MAX_ERROR_LENGTH);
}

function sanitizeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(metrics)
      .filter(
        ([, value]) => ['string', 'number', 'boolean'].includes(typeof value) || value === null
      )
      .slice(0, 30)
      .map(([key, value]) => {
        const safeKey = String(key).slice(0, 80);
        if (SENSITIVE_KEY_PATTERN.test(safeKey)) {
          return [safeKey, '[redacted]'];
        }
        return [safeKey, typeof value === 'string' ? sanitizeError(value.slice(0, 200)) : value];
      })
  );
}

function normaliseStatus(status) {
  return ['success', 'warning', 'failed', 'skipped'].includes(status) ? status : 'failed';
}

async function recordRun(
  {
    jobKey,
    status,
    trigger = 'scheduler',
    startedAt = new Date(),
    finishedAt = new Date(),
    metrics = {},
    error = null,
    metadata = {},
  },
  { db = dbUnified, log = logger } = {}
) {
  if (!jobKey || typeof jobKey !== 'string') {
    throw new TypeError('background job telemetry requires a jobKey');
  }

  const start = safeDate(startedAt) || new Date();
  const finish = safeDate(finishedAt) || new Date();
  const document = {
    id: `jobrun_${crypto.randomUUID()}`,
    jobKey: jobKey.slice(0, 120),
    status: normaliseStatus(status),
    trigger: String(trigger || 'scheduler').slice(0, 80),
    startedAt: start.toISOString(),
    finishedAt: finish.toISOString(),
    durationMs: Math.max(0, finish.getTime() - start.getTime()),
    metrics: sanitizeMetrics(metrics),
    error: sanitizeError(error),
    metadata: sanitizeMetrics(metadata),
    environment: process.env.NODE_ENV || 'development',
    createdAt: finish.toISOString(),
  };

  try {
    const inserted = await db.insertOne(COLLECTION, document);
    if (!inserted) {
      safeWarn(log, `[background-jobs] Run was not persisted for ${jobKey}`);
    }
  } catch (persistError) {
    safeWarn(log, `[background-jobs] Could not persist run for ${jobKey}:`, persistError.message);
  }

  return document;
}

function getDefinitions(now = new Date()) {
  const production = process.env.NODE_ENV === 'production';
  const badgeHours = require('../utils/badgeSchedule').badgeIntervalHours();

  return [
    {
      key: JOB_KEYS.SYSTEM_CHECKS,
      name: 'System checks',
      description: 'Checks public, protected and admin routes plus core APIs.',
      source: 'services/systemCheckService.js',
      schedule: process.env.SYSTEM_CHECKS_CRON || '0 3 * * *',
      scheduleSource: process.env.SYSTEM_CHECKS_CRON ? 'environment' : 'default',
      enabled: envEnabled('SYSTEM_CHECKS_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: 'system_checks',
      legacyFreshnessReliable: true,
    },
    {
      key: JOB_KEYS.ACTION_PROMPTS,
      name: 'Supplier action prompts',
      description:
        'Evaluates supplier action items and sends reminder emails within the configured cap.',
      source: 'services/actionPromptScheduler.js',
      schedule: process.env.ACTION_PROMPTS_CRON || '0 9 * * *',
      scheduleSource: process.env.ACTION_PROMPTS_CRON ? 'environment' : 'settings/default',
      enabled: envEnabled('ACTION_PROMPTS_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: 'settings.emailAutomation.actionPrompts.runHistory',
      legacyFreshnessReliable: true,
    },
    {
      key: JOB_KEYS.DATE_MANAGEMENT,
      name: 'Policy source review reminders',
      description:
        'Checks legal and policy source changes and sends review reminders. Published dates are changed only in reviewed, version-controlled edits.',
      source: 'services/dateManagementService.js',
      schedule: '0 2 1 * *',
      scheduleSource: 'default',
      enabled: true,
      expectedIntervalMs: 31 * 24 * 60 * 60 * 1000,
      staleAfterMs: 40 * 24 * 60 * 60 * 1000,
      legacyTelemetry: 'audit_logs (historical date-update records)',
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.BADGE_EVALUATION,
      name: 'Supplier badge evaluation',
      description: 'Re-evaluates supplier badges against the current badge definitions.',
      source: 'server.js / utils/badgeManagement.js',
      schedule: `every ${badgeHours} hour${badgeHours === 1 ? '' : 's'}`,
      scheduleSource: process.env.BADGE_EVAL_INTERVAL_HOURS ? 'environment' : 'default',
      enabled: true,
      expectedIntervalMs: badgeHours * 60 * 60 * 1000,
      staleAfterMs: Math.max(2, Math.ceil(badgeHours * 1.5)) * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
      name: 'Review-request expiry',
      description: 'Expires stale review invitations and releases their active reservation IDs.',
      source: 'services/reviewRequestMaintenance.service.js',
      schedule: process.env.REVIEW_REQUEST_MAINTENANCE_CRON || '15 * * * *',
      scheduleSource: process.env.REVIEW_REQUEST_MAINTENANCE_CRON ? 'environment' : 'default',
      enabled: envEnabled('REVIEW_REQUEST_MAINTENANCE_ENABLED', production),
      expectedIntervalMs: 60 * 60 * 1000,
      staleAfterMs: 3 * 60 * 60 * 1000,
      legacyTelemetry: 'reviewRequests.expiredAt (activity only)',
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.LOCATION_AUTO_PUBLISH,
      name: 'Location page auto-publish',
      description:
        'Publishes a UK city page once it has real supplier coverage, without touching any city an admin has already set.',
      source: 'services/locationAutoPublish.service.js',
      schedule: process.env.LOCATION_AUTO_PUBLISH_CRON || '30 3 * * *',
      scheduleSource: process.env.LOCATION_AUTO_PUBLISH_CRON ? 'environment' : 'default',
      enabled: envEnabled('LOCATION_AUTO_PUBLISH_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: `${JOB_KEYS.COMMUNITY_DIGEST}-daily`,
      jobKey: JOB_KEYS.COMMUNITY_DIGEST,
      cadence: 'daily',
      name: 'Community digest · daily',
      description:
        'Sends new-discussion digest emails to members opted into daily or weekly notifications.',
      source: 'services/communityDigest.service.js',
      schedule: process.env.COMMUNITY_DIGEST_DAILY_CRON || '0 8 * * *',
      scheduleSource: process.env.COMMUNITY_DIGEST_DAILY_CRON ? 'environment' : 'default',
      enabled: envEnabled('COMMUNITY_DIGEST_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: `${JOB_KEYS.COMMUNITY_DIGEST}-weekly`,
      jobKey: JOB_KEYS.COMMUNITY_DIGEST,
      cadence: 'weekly',
      name: 'Community digest · weekly',
      description: 'Sends weekly discussion digests to opted-in members.',
      source: 'services/communityDigest.service.js',
      schedule: process.env.COMMUNITY_DIGEST_WEEKLY_CRON || '0 8 * * 1',
      scheduleSource: process.env.COMMUNITY_DIGEST_WEEKLY_CRON ? 'environment' : 'default',
      enabled: envEnabled('COMMUNITY_DIGEST_ENABLED', production),
      expectedIntervalMs: 7 * 24 * 60 * 60 * 1000,
      staleAfterMs: 8 * 24 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.CONTENT_REVIEW,
      name: 'Content review tasks',
      description: 'Creates monthly content-review tasks and inspects recent deployment changes.',
      source: 'services/contentReviewScheduler.js',
      schedule: '17 8 * * *',
      scheduleSource: 'default',
      enabled: envEnabled('CONTENT_REVIEW_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.NOTIFICATION_CLEANUP,
      name: 'Notification cleanup',
      description: 'Purges expired and stale in-app notifications.',
      source: 'services/notificationCleanupScheduler.js',
      schedule: process.env.NOTIFICATION_CLEANUP_CRON || '20 3 * * *',
      scheduleSource: process.env.NOTIFICATION_CLEANUP_CRON ? 'environment' : 'default',
      enabled: envEnabled('NOTIFICATION_CLEANUP_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.VERIFICATION_REMINDER,
      name: 'Email verification reminders',
      description: 'Nudges users who signed up but never verified their email (max 2 reminders).',
      source: 'services/emailVerificationReminderScheduler.js',
      schedule: process.env.EMAIL_VERIFICATION_REMINDER_CRON || '40 9 * * *',
      scheduleSource: process.env.EMAIL_VERIFICATION_REMINDER_CRON ? 'environment' : 'default',
      enabled: envEnabled('EMAIL_VERIFICATION_REMINDER_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.BROWSE_NUDGE,
      name: 'Browse-supplier nudges',
      description:
        'Emails customers who saved suppliers but never made an enquiry, pointing them back to what they saved.',
      source: 'services/customerBrowseNudgeScheduler.js',
      schedule: process.env.BROWSE_NUDGE_CRON || '15 10 * * *',
      scheduleSource: process.env.BROWSE_NUDGE_CRON ? 'environment' : 'default',
      enabled: envEnabled('BROWSE_NUDGE_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
    {
      key: JOB_KEYS.NEWSLETTER_CADENCE,
      name: 'Automated newsletter cadence',
      description:
        'Sends the admin-configured recurring newsletter (weekly/monthly) when it falls due.',
      source: 'services/newsletterCadenceScheduler.js',
      schedule: process.env.NEWSLETTER_CADENCE_CRON || '30 8 * * *',
      scheduleSource: process.env.NEWSLETTER_CADENCE_CRON ? 'environment' : 'default',
      enabled: envEnabled('NEWSLETTER_CADENCE_ENABLED', production),
      expectedIntervalMs: 24 * 60 * 60 * 1000,
      staleAfterMs: 36 * 60 * 60 * 1000,
      legacyTelemetry: null,
      legacyFreshnessReliable: false,
    },
  ].map(definition => ({ ...definition, timezone: 'Etc/UTC', registeredAt: toIso(now) }));
}

function scheduledOccurrence(definition, now, direction) {
  const fields =
    typeof definition.schedule === 'string' ? definition.schedule.trim().split(/\s+/) : [];
  if (!(
    boundedCronExpression(definition.schedule) ||
    (fields.length === 6 &&
      boundedCronExpression(fields.slice(1).join(' ')) &&
      boundedCronExpression([fields[0], '*', '*', '*', '*'].join(' ')))
  )) {
    return null;
  }
  try {
    const expression = cronParser.parseExpression(definition.schedule, {
      currentDate: safeDate(now) || new Date(),
      tz: definition.timezone || 'Etc/UTC',
    });
    return expression[direction]().toDate();
  } catch {
    return null;
  }
}

function estimateNextRun(definition, latestAttempt, now = new Date()) {
  if (!definition.enabled) {
    return null;
  }
  const current = safeDate(now) || new Date();
  const latest = safeDate(latestAttempt && (latestAttempt.startedAt || latestAttempt.finishedAt));
  if (definition.key === JOB_KEYS.BADGE_EVALUATION) {
    if (!latest) {
      return null;
    } // Timer phase is not known before the first scheduled observation.
    return new Date(latest.getTime() + definition.expectedIntervalMs).toISOString();
  }
  return toIso(scheduledOccurrence(definition, current, 'next'));
}

function displayJobMetrics(run) {
  const metrics = sanitizeMetrics(run.metrics);
  if (run.jobKey === JOB_KEYS.DATE_MANAGEMENT && Object.hasOwn(metrics, 'datesUpdated')) {
    // Historical runners used a loosely derived flag, not publication evidence.
    metrics.legacyDatesUpdatedFlag = metrics.datesUpdated;
    delete metrics.datesUpdated;
  }
  return metrics;
}

const NEWSLETTER_OPTIONAL_COUNTS = [
  'queued',
  'suppressed',
  'outbox',
  'unknown',
  'pending',
  'claimed',
  'outboxUnavailable',
];

function isNewsletterCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function newsletterSkippedOutcome(metrics) {
  const countKeys = ['total', 'accepted', 'failed', 'sent', ...NEWSLETTER_OPTIONAL_COUNTS];
  if (
    (Object.hasOwn(metrics, 'skipped') && metrics.skipped !== true) ||
    countKeys.some(key => Object.hasOwn(metrics, key) && metrics[key] !== 0)
  ) {
    return 'unconfirmed';
  }
  return metrics.reason === 'not-due'
    ? 'not-due'
    : metrics.reason === 'email-disabled'
      ? 'email-disabled'
      : 'skipped';
}

function hasValidNewsletterBatchMetrics(metrics) {
  return !(
    (Object.hasOwn(metrics, 'skipped') && metrics.skipped !== false) ||
    ['not-due', 'email-disabled'].includes(metrics.reason) ||
    ![metrics.total, metrics.accepted, metrics.failed].every(isNewsletterCount) ||
    NEWSLETTER_OPTIONAL_COUNTS.some(
      key => Object.hasOwn(metrics, key) && !isNewsletterCount(metrics[key])
    ) ||
    (Object.hasOwn(metrics, 'complete') && typeof metrics.complete !== 'boolean')
  );
}

function hasBalancedNewsletterCounts(metrics, { total, accepted, failed }) {
  const accounted =
    accepted +
    failed +
    ['queued', 'suppressed', 'outbox', 'unknown', 'pending'].reduce(
      (sum, key) => sum + (metrics[key] || 0),
      0
    );
  return !(accounted !== total || (metrics.claimed || 0) > (metrics.unknown || 0));
}

function newsletterBatchOutcome(metrics) {
  if (!hasValidNewsletterBatchMetrics(metrics)) {
    return 'unconfirmed';
  }
  const { total, accepted, failed } = metrics;
  if (!hasBalancedNewsletterCounts(metrics, { total, accepted, failed })) {
    return 'unconfirmed';
  }
  if (metrics.pending || metrics.claimed || metrics.complete === false) {
    return 'attention';
  }
  if (total > 0 && failed === total) {
    return 'all-failed';
  }
  if (metrics.outboxUnavailable) {
    return 'attention';
  }
  if (total === 0) {
    return 'no-recipients';
  }
  return accepted === total ? 'accepted' : 'attention';
}

// The cadence wrapper records success when its callback returns. That is not
// a receipt of email acceptance. Keep the stored run status intact and classify
// only the recorded outcome for the operational read model.
function newsletterRunOutcome(run) {
  if (!run) {
    return null;
  }
  const metrics = run.metrics || {};
  if (run.status === 'failed') {
    return 'check-failed';
  }
  return run.status === 'skipped'
    ? newsletterSkippedOutcome(metrics)
    : newsletterBatchOutcome(metrics);
}

// The outcome is classified once on the raw receipt before display metrics are
// redacted, truncated or stripped of non-primitive values. Every read-model
// consumer must use that projection, never reinterpret the sanitized metrics.
function newsletterOutcomeHealth(run) {
  const outcome = run ? run.newsletterOutcome || 'unconfirmed' : null;
  if (['check-failed', 'all-failed'].includes(outcome)) {
    return 'failed';
  }
  if (run?.status === 'warning') {
    return 'warning';
  }
  return [null, 'not-due', 'no-recipients', 'accepted'].includes(outcome) ? 'healthy' : 'warning';
}

function normaliseTelemetryRun(run, source = 'background_job_runs') {
  return {
    id: run.id || (run._id ? String(run._id) : null),
    status: normaliseStatus(run.status),
    trigger: run.trigger || 'scheduler',
    startedAt: toIso(run.startedAt),
    finishedAt: toIso(run.finishedAt || run.createdAt || run.startedAt),
    durationMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
    metrics: displayJobMetrics(run),
    ...(run.jobKey === JOB_KEYS.NEWSLETTER_CADENCE
      ? { newsletterOutcome: newsletterRunOutcome({ ...run, status: normaliseStatus(run.status) }) }
      : {}),
    error: sanitizeError(run.error),
    source,
  };
}

function normaliseSystemCheckRun(run) {
  const checks = Array.isArray(run.checks) ? run.checks : [];
  const failed = checks.filter(check => !check.ok).length;
  const warnings = checks.filter(check => check.ok && check.warning).length;
  return normaliseTelemetryRun(
    {
      ...run,
      status: run.status === 'pass' ? 'success' : 'failed',
      trigger: run.triggeredBy ? 'manual' : 'scheduler',
      metrics: {
        total: checks.length,
        passed: checks.length - failed,
        failed,
        warnings,
      },
      error: failed > 0 ? `${failed} system check${failed === 1 ? '' : 's'} failed` : null,
    },
    'system_checks'
  );
}

function normaliseActionPromptRun(run) {
  const errors = Number(run.errors || 0);
  return normaliseTelemetryRun(
    {
      ...run,
      status: errors > 0 || run.cappedByLimit ? 'warning' : 'success',
      trigger: run.dryRun ? 'dry-run' : run.trigger || 'scheduler',
      metrics: {
        scanned: Number(run.scanned || 0),
        sent: Number(run.sent || 0),
        skippedCadence: Number(run.skippedCadence || 0),
        errors,
        cappedByLimit: Boolean(run.cappedByLimit),
      },
      error: errors > 0 ? `${errors} supplier record${errors === 1 ? '' : 's'} failed` : null,
    },
    'settings.actionPromptHistory'
  );
}

function normaliseDateAuditRun(run) {
  return normaliseTelemetryRun(
    {
      ...run,
      status: 'success',
      trigger: 'scheduler',
      startedAt: run.timestamp || run.createdAt,
      finishedAt: run.timestamp || run.createdAt,
      metrics: { historicalDateUpdateRecorded: true },
    },
    'audit_logs'
  );
}

function normaliseReviewActivity(run) {
  return normaliseTelemetryRun(
    {
      ...run,
      status: 'success',
      trigger: 'scheduler',
      startedAt: run.expiredAt,
      finishedAt: run.expiredAt,
      metrics: { expired: 1 },
    },
    'reviewRequests.expiredAt'
  );
}

// Callers throughout this codebase pass a variety of partial logger mocks
// (e.g. `{ info, error }` with no `warn`) into scheduler dependencies. Fall
// back rather than let a logging call itself crash the process.
function safeWarn(log, ...args) {
  const warn = log?.warn || log?.error || logger.warn;
  warn(...args);
}

async function safeQuery(label, operation, fallback, log = logger) {
  try {
    return await operation();
  } catch (error) {
    safeWarn(log, `[background-jobs] Could not load ${label}:`, error.message);
    return fallback;
  }
}

function classifyHealth(definition, history, now = new Date()) {
  if (!definition.enabled) {
    return 'disabled';
  }
  const latest = history[0] || null;
  if (!latest) {
    return 'unknown';
  }
  const newsletter = definition.key === JOB_KEYS.NEWSLETTER_CADENCE;
  if (latest.status === 'failed' || (newsletter && latest.newsletterOutcome === 'all-failed')) {
    return 'failed';
  }
  const latestSuccess = history.find(run => run.status === 'success' || run.status === 'warning');
  const hasReliableFreshness =
    Boolean(definition.legacyFreshnessReliable) || history.some(run => run.source === COLLECTION);
  const successAt = safeDate(latestSuccess?.finishedAt);
  if (!hasReliableFreshness) {
    return latest.status === 'warning' || latest.status === 'skipped' ? 'warning' : 'unknown';
  }
  if (definition.schedule && definition.key !== JOB_KEYS.BADGE_EVALUATION) {
    // Derive the last due tick from the real recurrence, not a daily constant.
    // Allow five minutes for start-up/queue delay; this isn't proof of an exact tick.
    const due = scheduledOccurrence(definition, new Date(now.getTime() - 5 * 60000), 'prev');
    const attemptAt = safeDate(latest.startedAt || latest.finishedAt);
    if (!due || !attemptAt) {
      return 'unknown';
    }
    if (attemptAt.getTime() < due.getTime()) {
      return 'overdue';
    }
  } else if (successAt && now.getTime() - successAt.getTime() > definition.staleAfterMs) {
    return 'overdue';
  }
  if (newsletter) {
    // A routine not-due check is fresh scheduler evidence, not a new batch.
    // Don't let it erase the most recent recorded failed/unfinished attempt.
    const effectiveRun =
      latest.newsletterOutcome === 'not-due'
        ? history.find(run => run.status !== 'skipped')
        : latest;
    return newsletterOutcomeHealth(effectiveRun);
  }
  if (latest.status === 'warning' || latest.status === 'skipped') {
    return 'warning';
  }
  return 'healthy';
}

function getVisibility(definition, history) {
  if (history.some(run => run.source === COLLECTION)) {
    return 'full';
  }
  if (history.length > 0 || definition.legacyTelemetry) {
    return 'partial';
  }
  return 'configuration-only';
}

function isScheduledEvidence(run) {
  return run.trigger !== 'manual' && run.trigger !== 'dry-run';
}

function orderJobHistory(history) {
  return [...history].sort((a, b) => {
    const aDate = safeDate(a.finishedAt || a.startedAt);
    const bDate = safeDate(b.finishedAt || b.startedAt);
    return (bDate ? bDate.getTime() : 0) - (aDate ? aDate.getTime() : 0);
  });
}

function selectJobEvidence(definition, evidence) {
  const allEvidence = [...evidence].sort(
    (a, b) =>
      new Date(b.finishedAt || b.startedAt || 0) - new Date(a.finishedAt || a.startedAt || 0)
  );
  const hasSharedTelemetry = allEvidence.some(run => run.source === COLLECTION);
  // Manual and dry-run telemetry cannot retire an older reliable scheduled record.
  // Activity-only legacy evidence cannot establish scheduler execution once real
  // trigger-aware telemetry is present, even if that telemetry was manual only.
  const authoritativeHistory = allEvidence.filter(
    run => !hasSharedTelemetry || definition.legacyFreshnessReliable || run.source === COLLECTION
  );
  const schedulerHistory = authoritativeHistory.filter(isScheduledEvidence);
  const latestScheduled = schedulerHistory[0] || null;
  const latest = latestScheduled || authoritativeHistory[0] || null;
  const latestSuccess = schedulerHistory.find(run => run.status === 'success') || null;
  const latestFailure = schedulerHistory.find(run => run.status === 'failed') || null;
  return { allEvidence, schedulerHistory, latestScheduled, latest, latestSuccess, latestFailure };
}

function runTimestamp(run) {
  return run ? run.finishedAt || run.startedAt : null;
}

function describeJobEvidence(definition, selected, now, readState) {
  const { allEvidence, latestScheduled, latest, latestSuccess, latestFailure } = selected;
  const unavailable = readState === 'unavailable';
  return {
    telemetry: getVisibility(definition, allEvidence),
    evidenceState: unavailable ? 'unavailable' : allEvidence.length ? 'recorded' : 'not-recorded',
    evidenceConfirmedAt: unavailable ? null : toIso(now),
    evidenceSource: unavailable ? null : latest?.source || null,
    legacyTelemetry: definition.legacyTelemetry,
    lastAttempt: runTimestamp(latestScheduled),
    lastSuccess: runTimestamp(latestSuccess),
    lastFailure: runTimestamp(latestFailure),
    latestDurationMs: latest ? latest.durationMs : null,
    latestMetrics: latest ? latest.metrics : {},
    latestError: latest ? latest.error : null,
    ...(definition.key === JOB_KEYS.NEWSLETTER_CADENCE
      ? {
          latestNewsletterCheck: unavailable ? null : latestScheduled?.newsletterOutcome || null,
          latestNewsletterBatch:
            !unavailable && latestSuccess
              ? {
                  outcome: latestSuccess.newsletterOutcome || 'unconfirmed',
                  finishedAt: runTimestamp(latestSuccess),
                  metrics: latestSuccess.metrics,
                }
              : null,
        }
      : {}),
  };
}

function buildJob(
  definition,
  history,
  now,
  runtime = null,
  evidence = history,
  readState = 'available'
) {
  const ordered = orderJobHistory(history);
  const selected = selectJobEvidence(definition, evidence);
  const { latestScheduled, schedulerHistory } = selected;
  const effective = {
    ...definition,
    enabled:
      runtime && typeof runtime.scheduled === 'boolean' ? runtime.scheduled : definition.enabled,
    schedule: runtime?.cronExpr || runtime?.rule || definition.schedule,
  };
  const nextRun =
    effective.enabled && readState !== 'unavailable'
      ? toIso(runtime?.nextRun) || estimateNextRun(effective, latestScheduled, now)
      : null;

  return {
    key: definition.key,
    name: definition.name,
    description: definition.description,
    source: definition.source,
    enabled: effective.enabled,
    schedule: effective.schedule,
    scheduleSource: definition.scheduleSource,
    timezone: effective.timezone,
    cadence: definition.cadence || null,
    nextRun,
    health:
      readState === 'unavailable'
        ? 'unavailable'
        : classifyHealth(effective, schedulerHistory, now),
    ...describeJobEvidence(definition, selected, now, readState),
    history: ordered,
  };
}

async function getDashboardData({
  db = dbUnified,
  dateService = null,
  now = new Date(),
  historyLimit = DEFAULT_HISTORY_LIMIT,
  log = logger,
} = {}) {
  const safeLimit = Math.min(
    MAX_HISTORY_LIMIT,
    Math.max(1, Number.parseInt(historyLimit, 10) || DEFAULT_HISTORY_LIMIT)
  );
  const definitions = getDefinitions(now);

  const failures = new Set();
  const checked = (label, operation, fallback) =>
    safeQuery(
      label,
      async () => {
        try {
          const value = await operation();
          if (Array.isArray(fallback) && !Array.isArray(value)) {
            throw new Error('Invalid history response');
          }
          return value;
        } catch (error) {
          failures.add(label);
          throw error;
        }
      },
      fallback,
      log
    );
  const strict = { throwOnError: true, requireCurrent: true };
  const latestOptions = { sort: { finishedAt: -1, id: -1, startedAt: -1 }, limit: 1, ...strict };
  const pageOptions = { ...latestOptions, limit: safeLimit };
  const scheduled = { trigger: { $nin: ['manual', 'dry-run'] } };
  const telemetryByJob = new Map();
  // Query each job independently. The history page does not define its health,
  // latest failure or last success, even on the compact health endpoint.
  await Promise.all(
    definitions.map(async ({ key, jobKey = key, cadence }) => {
      const label = `run history for ${key}`;
      await checked(
        label,
        async () => {
          const base = { jobKey, ...(cadence ? { 'metrics.cadence': cadence } : {}) };
          const filters = [
            base,
            { ...base, ...scheduled },
            { ...base, ...scheduled, status: 'success' },
            { ...base, ...scheduled, status: 'failed' },
          ];
          const result = await Promise.all(
            filters.map((filter, i) =>
              db.findWithOptions(COLLECTION, filter, i === 0 ? pageOptions : latestOptions)
            )
          );
          if (!result.every(Array.isArray)) {
            throw new Error('Invalid job history response');
          }
          const matches = rows =>
            rows
              .filter(
                row => row?.jobKey === jobKey && (!cadence || row.metrics?.cadence === cadence)
              )
              .map(row => normaliseTelemetryRun(row));
          const page = matches(result[0]).slice(0, safeLimit);
          const evidence = [...page, ...result.slice(1).flatMap(matches)];
          const seen = new Set();
          telemetryByJob.set(key, {
            page,
            evidence: evidence.filter(row => {
              const id = row.id || JSON.stringify(row);
              if (seen.has(id)) {
                return false;
              }
              seen.add(id);
              return true;
            }),
          });
        },
        null
      );
    })
  );
  const [unattributedDigest, systemRuns, settings, dateAudits, reviewActivity] = await Promise.all([
    checked(
      'unattributed digest history',
      () =>
        db.findWithOptions(
          COLLECTION,
          { jobKey: JOB_KEYS.COMMUNITY_DIGEST, 'metrics.cadence': { $nin: ['daily', 'weekly'] } },
          pageOptions
        ),
      []
    ),
    checked(
      'system-check history',
      async () => {
        const scheduledOnly = {
          $or: [{ triggeredBy: { $exists: false } }, { triggeredBy: null }, { triggeredBy: '' }],
        };
        const options = { ...strict, sort: { startedAt: -1 } };
        const sets = await Promise.all([
          db.findWithOptions('system_checks', {}, { ...options, limit: MAX_HISTORY_LIMIT }),
          db.findWithOptions('system_checks', scheduledOnly, { ...options, limit: 1 }),
          db.findWithOptions(
            'system_checks',
            { ...scheduledOnly, status: 'pass' },
            { ...options, limit: 1 }
          ),
          db.findWithOptions(
            'system_checks',
            { ...scheduledOnly, status: { $ne: 'pass' } },
            { ...options, limit: 1 }
          ),
        ]);
        if (!sets.every(Array.isArray)) {
          throw new Error('Invalid system check history');
        }
        const seen = new Set();
        return sets.flat().filter(row => {
          const id = row.id || row._id || JSON.stringify(row);
          if (seen.has(id)) {
            return false;
          }
          seen.add(id);
          return true;
        });
      },
      []
    ),
    checked(
      'action-prompt history',
      async () => {
        const current = await db.read('settings', strict);
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
          throw new Error('Invalid settings receipt');
        }
        return current;
      },
      {}
    ),
    checked(
      'date-management audit history',
      () =>
        db.findWithOptions(
          'audit_logs',
          { action: 'AUTO_DATE_UPDATE' },
          { ...strict, sort: { timestamp: -1 }, limit: MAX_HISTORY_LIMIT }
        ),
      []
    ),
    checked(
      'review-request expiry activity',
      () =>
        db.findWithOptions(
          'reviewRequests',
          { status: 'expired' },
          { ...strict, sort: { expiredAt: -1 }, limit: MAX_HISTORY_LIMIT }
        ),
      []
    ),
  ]);

  const actionPromptSettings = settings?.emailAutomation?.actionPrompts || {};
  const actionHistory = Array.isArray(actionPromptSettings.runHistory)
    ? actionPromptSettings.runHistory
    : [];
  const effectiveDefinitions = definitions.map(definition => {
    if (definition.key !== JOB_KEYS.ACTION_PROMPTS || process.env.ACTION_PROMPTS_CRON) {
      return definition;
    }
    if (failures.has('action-prompt history')) {
      return { ...definition, schedule: null, scheduleSource: 'unavailable' };
    }
    if (!actionPromptSettings.cron) {
      return definition;
    }
    return {
      ...definition,
      schedule: actionPromptSettings.cron,
      scheduleSource: 'settings',
    };
  });

  const legacyByJob = new Map([
    [JOB_KEYS.SYSTEM_CHECKS, (systemRuns || []).map(normaliseSystemCheckRun)],
    [JOB_KEYS.ACTION_PROMPTS, actionHistory.map(normaliseActionPromptRun)],
    [JOB_KEYS.DATE_MANAGEMENT, (dateAudits || []).map(normaliseDateAuditRun)],
    [JOB_KEYS.BADGE_EVALUATION, []],
    [JOB_KEYS.REVIEW_REQUEST_MAINTENANCE, (reviewActivity || []).map(normaliseReviewActivity)],
  ]);

  let dateRuntime = null;
  if (dateService && typeof dateService.getStatus === 'function') {
    try {
      dateRuntime = dateService.getStatus();
    } catch (error) {
      failures.add('date schedule');
      safeWarn(log, '[background-jobs] Could not read date service runtime status:', error.message);
    }
  }

  const jobs = effectiveDefinitions.map(definition => {
    const persisted = telemetryByJob.get(definition.key) || { page: [], evidence: [] };
    const legacy = legacyByJob.get(definition.key) || [];
    const combined = [...persisted.page, ...legacy]
      .sort(
        (a, b) =>
          new Date(b.finishedAt || b.startedAt || 0) - new Date(a.finishedAt || a.startedAt || 0)
      )
      .slice(0, safeLimit);
    return buildJob(
      definition,
      combined,
      safeDate(now) || new Date(),
      definition.key === JOB_KEYS.DATE_MANAGEMENT ? dateRuntime : null,
      [...persisted.evidence, ...legacy],
      failures.has(`run history for ${definition.key}`) ||
        (definition.key === JOB_KEYS.ACTION_PROMPTS &&
          !process.env.ACTION_PROMPTS_CRON &&
          failures.has('action-prompt history')) ||
        (definition.key === JOB_KEYS.DATE_MANAGEMENT && failures.has('date schedule')) ||
        (!persisted.evidence.some(isScheduledEvidence) &&
          failures.has(
            {
              [JOB_KEYS.SYSTEM_CHECKS]: 'system-check history',
              [JOB_KEYS.ACTION_PROMPTS]: 'action-prompt history',
              [JOB_KEYS.DATE_MANAGEMENT]: 'date-management audit history',
              [JOB_KEYS.REVIEW_REQUEST_MAINTENANCE]: 'review-request expiry activity',
            }[definition.key]
          ))
        ? 'unavailable'
        : 'available'
    );
  });

  const attentionStates = new Set(['failed', 'overdue', 'warning', 'unknown', 'unavailable']);
  const summary = {
    total: jobs.length,
    healthy: jobs.filter(job => job.health === 'healthy').length,
    attention: jobs.filter(job => attentionStates.has(job.health)).length,
    failed: jobs.filter(job => job.health === 'failed').length,
    overdue: jobs.filter(job => job.health === 'overdue').length,
    disabled: jobs.filter(job => job.health === 'disabled').length,
    unknown: jobs.filter(job => job.health === 'unknown').length,
    unavailable: jobs.filter(job => job.health === 'unavailable').length,
    limitedTelemetry: jobs.filter(job => job.telemetry !== 'full').length,
  };

  return {
    generatedAt: (safeDate(now) || new Date()).toISOString(),
    summary,
    evidenceState: failures.size ? 'partial' : 'available',
    unattributedDigest: (Array.isArray(unattributedDigest) ? unattributedDigest : [])
      .filter(
        run =>
          run.jobKey === JOB_KEYS.COMMUNITY_DIGEST &&
          !['daily', 'weekly'].includes(run.metrics?.cadence)
      )
      .map(run => normaliseTelemetryRun(run)),
    jobs,
  };
}

/**
 * Most recent recorded run for a single job, or null if none exists yet.
 * Used to decide whether a scheduler needs a missed-run catch-up at startup
 * (see services/scheduledJobRunner.js runIfMissed()).
 *
 * `extraFilter` lets a caller narrow within a jobKey that records more than
 * one logically-distinct run type — e.g. `{ 'metrics.cadence': 'weekly' }`
 * for a job that shares one jobKey across multiple cadences — so a recent
 * run of one type isn't mistaken for evidence that another type isn't
 * overdue.
 */
async function getLatestRun(jobKey, { db = dbUnified, log = logger, extraFilter = {} } = {}) {
  try {
    const rows = await db.findWithOptions(
      COLLECTION,
      { jobKey, ...extraFilter },
      { sort: { finishedAt: -1 }, limit: 1 }
    );
    return rows?.[0] || null;
  } catch (error) {
    safeWarn(log, `[background-jobs] Could not load latest run for ${jobKey}:`, error.message);
    return null;
  }
}

module.exports = {
  COLLECTION,
  DEFAULT_HISTORY_LIMIT,
  JOB_KEYS,
  classifyHealth,
  estimateNextRun,
  getDashboardData,
  getDefinitions,
  getLatestRun,
  recordRun,
  sanitizeError,
  sanitizeMetrics,
};

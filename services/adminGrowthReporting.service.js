'use strict';

const DAY_MS = 86400000;
// Persisted creation times use ISO dates/timestamps. A timestamp needs an
// explicit zone so it cannot silently move between calendar buckets by host TZ.
const ISO_CREATION =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function validCalendarDate(year, month, day) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= monthLengths[month - 1];
}

function creationTimestamp(value) {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (Number.isSafeInteger(value)) {
    // Legacy numeric timestamps use the Date constructor's explicit ms unit.
    return new Date(value).getTime();
  }
  if (typeof value !== 'string') {
    return NaN;
  }
  const text = value.trim();
  const parts = ISO_CREATION.exec(text);
  if (!parts) {
    return NaN;
  }
  const [, year, month, day, hour, minute, second] = parts;
  if (!validCalendarDate(Number(year), Number(month), Number(day))) {
    return NaN;
  }
  if (Number(hour || 0) > 23 || Number(minute || 0) > 59 || Number(second || 0) > 59) {
    return NaN;
  }
  return Date.parse(text);
}

function countByDate(rows, labels, now) {
  if (!Array.isArray(rows)) {
    throw new Error('Growth report source unavailable');
  }
  const counts = new Map(labels.map(date => [date, 0]));
  let unknownDates = 0;
  for (const row of rows) {
    const timestamp = creationTimestamp(row?.createdAt);
    if (!Number.isFinite(timestamp) || timestamp > now) {
      unknownDates++;
      continue;
    }
    const day = new Date(timestamp).toISOString().slice(0, 10);
    if (counts.has(day)) {
      counts.set(day, counts.get(day) + 1);
    }
  }
  return { counts, unknownDates };
}

function buildGrowthReport(users, plans, now = Date.now()) {
  const endDay = new Date(now);
  const midnight = endDay.setUTCHours(0, 0, 0, 0);
  const labels = Array.from({ length: 14 }, (_, index) =>
    new Date(midnight - (13 - index) * DAY_MS).toISOString().slice(0, 10)
  );
  const signups = countByDate(users, labels, now);
  const creations = countByDate(plans, labels, now);
  return {
    series: labels.map(date => ({
      date,
      signups: signups.counts.get(date),
      plans: creations.counts.get(date),
    })),
    coverage: {
      timeZone: 'UTC',
      unknownSignupDates: signups.unknownDates,
      unknownPlanDates: creations.unknownDates,
    },
  };
}

module.exports = { buildGrowthReport };

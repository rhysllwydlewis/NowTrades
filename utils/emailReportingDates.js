'use strict';

// Calendar-date filters follow the reporting clock shown in Email Centre, not
// the operator's device timezone. Each local midnight is resolved independently
// so 23-hour and 25-hour UK days have their correct exclusive ending.
const REPORTING_TIME_ZONE = 'Europe/London';
const offsetFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: REPORTING_TIME_ZONE,
  timeZoneName: 'longOffset',
});
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function londonMidnight(value, followingDay = false) {
  const nominal = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(nominal.getTime()) || nominal.toISOString().slice(0, 10) !== value) {
    return null;
  }
  if (followingDay) {
    nominal.setUTCDate(nominal.getUTCDate() + 1);
  }
  const zone = offsetFormatter
    .formatToParts(nominal)
    .find(part => part.type === 'timeZoneName').value;
  // UK clocks change during the small hours, never at either local midnight
  // or its nominal UTC instant on the same calendar date.
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(zone);
  const minutes = match
    ? (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '+' ? 1 : -1)
    : 0;
  return new Date(nominal.getTime() - minutes * 60000).toISOString();
}

function emailDateFilter(query) {
  const filter = {};
  if (typeof query.fromDate === 'string' && DATE_ONLY.test(query.fromDate)) {
    const start = londonMidnight(query.fromDate);
    if (start) {
      filter.$gte = start;
    }
  } else if (query.fromDate && !Number.isNaN(Date.parse(query.fromDate))) {
    filter.$gte = new Date(query.fromDate).toISOString();
  }
  if (typeof query.toDate === 'string' && DATE_ONLY.test(query.toDate)) {
    const end = londonMidnight(query.toDate, true);
    if (end) {
      filter.$lt = end;
    }
  } else if (query.toDate && !Number.isNaN(Date.parse(query.toDate))) {
    // Preserve the exact-instant API contract for callers supplying a timestamp.
    filter.$lte = new Date(query.toDate).toISOString();
  }
  return filter;
}

module.exports = { emailDateFilter };

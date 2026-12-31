'use strict';

// Node timers overflow above 2^31-1 ms and otherwise reset to 1 ms. A
// mistyped interval must not make every account reconcile every millisecond.
const MAX_HOURS = Math.floor((2 ** 31 - 1) / 3600000);
function badgeIntervalHours(value = process.env.BADGE_EVAL_INTERVAL_HOURS) {
  const hours = Number(value);
  return Number.isInteger(hours) && hours >= 1 && hours <= MAX_HOURS ? hours : 24;
}
module.exports = { badgeIntervalHours };

'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

test('subscription actions use confirmed plan state, recover billing, and lock competing requests', () => {
  const output = execFileSync(
    process.execPath,
    ['tests/helpers/supplier-subscription-safety-scenario.cjs'],
    { cwd: path.join(__dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  expect(JSON.parse(output)).toEqual({
    recoveryCard: 'Manage billing',
    recoveryOtherDisabled: true,
    recoveryBanner: true,
    recoveryPortal: 1,
    recoveryCheckout: 0,
    forgedSuccessAbsent: true,
    forgedPending: true,
    noQuery: true,
    noDefaultTrial: true,
    trialLabel: 'Start 14-day trial',
    unconfiguredYearDisabled: true,
    failedStatusDisabled: true,
    failedStatusNoCheckout: true,
    failedPlanDisabled: true,
    concurrentCheckout: 1,
    customerNoCheckout: true,
    pendingContinue: true,
    otherPlanBlocked: true,
    cancelExact: true,
    cancelledUnlocks: true,
    uncertainStillBlocked: true,
    resumeExact: true,
    unknownIntentBlocked: true,
    completeBlocked: true,
  });
});

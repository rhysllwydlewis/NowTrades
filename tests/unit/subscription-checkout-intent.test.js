'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

test('one durable checkout slot prevents competing contracts, preserves uncertain outcomes, and fences cancellation', () => {
  const output = execFileSync(
    process.execPath,
    ['tests/helpers/subscription-checkout-intent-scenario.cjs'],
    {
      cwd: path.join(__dirname, '../..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LOG_LEVEL: 'error', NODE_ENV: 'test' },
    }
  );
  expect(JSON.parse(output)).toEqual({
    ownerRowCustomerReusedAndResumeFenced: true,
    duplicateOwnerRowsBlockCreation: true,
    competingPlans: true,
    sameIntent: true,
    lostAckRetried: true,
    unknownNeverRotated: true,
    verifiedExpiryRotates: true,
    explicitCancellation: true,
    completedPendingAndTerminal: true,
    freshProviderState: true,
    legacyAdopted: true,
    oldUnconfirmedBlocked: true,
    truncatedListBlocked: true,
    wrongCustomerBlocked: true,
    localFallbackBlocked: true,
    cancelBeforeProviderFences: true,
    cancelDuringProviderFences: true,
    accountIsolation: true,
    paymentReferenceIdempotent: true,
  });
});

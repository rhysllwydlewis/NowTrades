'use strict';
const path = require('node:path');
const { execFileSync } = require('node:child_process');
test('Stripe reconciliation only grants verified active/trialing access; ordering, claims, and retries are safe', () => {
  const output = execFileSync(
    process.execPath,
    ['tests/helpers/stripe-webhook-reconciliation-scenario.cjs'],
    {
      cwd: path.join(__dirname, '../..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_NO_WARNINGS: '1', LOG_LEVEL: 'error', NODE_ENV: 'test' },
    }
  );
  expect(JSON.parse(output)).toEqual({
    exactPaidCheckout: true,
    duplicateEvent: true,
    unboundLegacyCheckoutRequiresIndependentContractEvidence: true,
    asyncCheckoutProof: true,
    missingSubscriptionNoGrant: true,
    incompleteNeverGranted: true,
    requiredInvoiceProof: true,
    validTrialOnly: true,
    noInventedDates: true,
    wrongOwnerBlocked: true,
    conflictingCustomerBlocked: true,
    userRowOnlyConflictBlocksEntitlement: true,
    unknownPriceNeverSelfAuthenticates: true,
    invoiceFirstAndLogicalDuplicate: true,
    zeroInvoiceNoReward: true,
    noOutOfOrderRestoreOrUnbackedDowngrade: true,
    failureRecoveryAndLateFailure: true,
    scheduledPriceChangeOnly: true,
    providerAndTransactionalRetry: true,
    durablePostCommitEffect: true,
    customerLeaseFencesStaleWorker: true,
    localFallbackBlocked: true,
    refundCannotBeReversedByOldPayment: true,
    refundDatesRemainImmutable: true,
    explicitOtherLiveEntitlementPreserved: true,
    cloverInvoiceLinkAndItemPeriods: true,
    checkoutReadsEveryInvoicePaymentPage: true,
    renewalRefundBeforeInvoiceRecorded: true,
    earlyRefundMergedOnlyWithExactCheckout: true,
    expiredPeriodCancellationOnce: true,
    unrelatedInvoiceBlocked: true,
    foreignPaymentReferenceBlocked: true,
    expiredCheckoutNoGrant: true,
  });
});

'use strict';

const CREDIT_MATURITY_DAYS = 30;
const DAY = 86400000;
const REWARD_TOTAL_FIELDS = Object.freeze({
  PACKAGE_BONUS: 'packageBonusTotal',
  SUBSCRIPTION_BONUS: 'subscriptionBonusTotal',
  REFERRAL_SIGNUP_BONUS: 'signupBonusTotal',
  FIRST_REVIEW_BONUS: 'reviewBonusTotal',
});

/**
 * One pure effective ledger projection for partner balances and admin receipts.
 * The underlying ledger remains intact for history. A voided reward has no debit,
 * whereas a matured clawback already has a financial debit in the ledger.
 */
function projectPartnerLedger(
  rows,
  { now = Date.now(), maturityDays = CREDIT_MATURITY_DAYS } = {}
) {
  if (!Array.isArray(rows)) {
    throw new Error('Partner ledger is unavailable.');
  }
  const totals = {
    balance: 0,
    totalEarned: 0,
    packageBonusTotal: 0,
    subscriptionBonusTotal: 0,
    signupBonusTotal: 0,
    reviewBonusTotal: 0,
    adjustmentTotal: 0,
    redeemed: 0,
    voidedPendingPoints: 0,
    clawedBackPoints: 0,
  };
  let availableEarned = 0;
  let maturingEarned = 0;
  let negativeAdjustments = 0;

  for (const txn of rows) {
    if (!Number.isSafeInteger(txn?.amount)) {
      throw new Error('Partner ledger amount is unconfirmed.');
    }
    const amount = txn.amount;
    const rewardField = Object.hasOwn(REWARD_TOTAL_FIELDS, txn.type)
      ? REWARD_TOTAL_FIELDS[txn.type]
      : null;
    const reversedReward = Boolean(rewardField && amount > 0 && txn.reversedAt);
    if (reversedReward && txn.reversalMode === 'void_pending') {
      totals.voidedPendingPoints += amount;
      continue;
    }
    const clawedBack = reversedReward && txn.reversalMode === 'debit_matured';
    if (clawedBack) {
      totals.clawedBackPoints += amount;
    }
    totals.balance += amount;
    if (!Number.isSafeInteger(totals.balance)) {
      throw new Error('Partner ledger balance is outside the supported range.');
    }
    if (rewardField && !reversedReward) {
      totals[rewardField] += amount;
    }
    if (txn.type === 'ADJUSTMENT') {
      totals.adjustmentTotal += amount;
      if (amount < 0) {
        negativeAdjustments += amount;
      }
    } else if (txn.type === 'REDEEM' || txn.type === 'CASHOUT_HOLD') {
      totals.redeemed += Math.abs(amount);
    } else if (txn.type === 'CASHOUT_RELEASE') {
      totals.redeemed -= Math.abs(amount);
    }

    if (amount <= 0 || txn.type === 'CASHOUT_RELEASE') {
      continue;
    }
    if (!reversedReward) {
      totals.totalEarned += amount;
    }

    const createdAt = Date.parse(txn.createdAt);
    const explicitMaturity = Date.parse(txn.maturesAt);
    // An explicit future risk maturity can delay normal maturity; it cannot
    // bring forward the base holding period. Adjustments are immediate.
    // A matured clawback is financially paired with its debit; do not put
    // the original credit into a maturing bucket as well.
    const mature =
      txn.type === 'ADJUSTMENT' ||
      clawedBack ||
      (Number.isFinite(createdAt) &&
        createdAt <= now - maturityDays * DAY &&
        (!Number.isFinite(explicitMaturity) || explicitMaturity <= now));
    if (mature) {
      availableEarned += amount;
    } else {
      maturingEarned += amount;
    }
  }
  if (
    ![...Object.values(totals), availableEarned, maturingEarned, negativeAdjustments].every(
      Number.isSafeInteger
    )
  ) {
    throw new Error('Partner ledger totals are outside the supported range.');
  }
  // Debits consume available points first. Any remainder reduces future
  // points; neither bucket may purport to hold more than the actual net ledger.
  const nonNegativeBalance = Math.max(0, totals.balance);
  const availableBalance = Math.max(
    0,
    Math.min(nonNegativeBalance, availableEarned - totals.redeemed + negativeAdjustments)
  );
  const maturingBalance = Math.max(
    0,
    Math.min(maturingEarned, nonNegativeBalance - availableBalance)
  );

  return {
    ...totals,
    availableBalance,
    maturingBalance,
    transactions: [...rows].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
  };
}

module.exports = { projectPartnerLedger, CREDIT_MATURITY_DAYS };

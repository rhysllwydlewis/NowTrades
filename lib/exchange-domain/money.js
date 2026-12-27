'use strict';

class DomainError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
  }
}
function requireThat(test, code, message, status) {
  if (!test) {
    throw new DomainError(code, message, status);
  }
}
function integer(v, name, min = 0) {
  requireThat(
    Number.isSafeInteger(v) && v >= min,
    'INVALID_AMOUNT',
    `${name} must be a safe integer ≥ ${min}`
  );
  return v;
}
function safe(n) {
  requireThat(
    n >= 0n && n <= BigInt(Number.MAX_SAFE_INTEGER),
    'AMOUNT_OVERFLOW',
    'Amount exceeds supported range'
  );
  return Number(n);
}
/** All prices refer to one full credit. Round the consideration first; round each fee independently. */
function quote({ quantityHalfUnits, unitPricePence, escrowFeePence }) {
  const q = BigInt(integer(quantityHalfUnits, 'quantityHalfUnits', 1));
  const p = BigInt(integer(unitPricePence, 'unitPricePence', 1));
  const e = BigInt(integer(escrowFeePence, 'escrowFeePence'));
  const g = (q * p + 1n) / 2n;
  const fee = (g + 20n) / 40n;
  return {
    currency: 'GBP',
    feeVersion: 'CHMM-SANDBOX-2.5x2-v1',
    quantityHalfUnits,
    unitPricePence,
    grossPence: safe(g),
    buyerFeePence: safe(fee),
    sellerFeePence: safe(fee),
    escrowFeePence,
    buyerTotalPence: safe(g + fee + e),
    sellerNetPence: safe(g - fee),
    platformFeePence: safe(fee * 2n),
    taxStatus: 'EXCLUDED_UNCONFIRMED',
    feePayableOn: 'SUCCESSFUL_SETTLEMENT',
    scope: 'SANDBOX_ONLY',
  };
}
module.exports = { DomainError, requireThat, integer, safe, quote };

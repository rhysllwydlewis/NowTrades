/* Read-only formatting of confirmed provider reporting receipts. */
'use strict';
(function () {
  // Same provider minor-unit convention as the server's reporting service.
  const ZERO_DECIMAL = new Set(
    'bif clp djf gnf jpy kmf krw mga pyg rwf vnd vuv xaf xof xpf'.split(' ')
  );
  const TWO_DECIMAL = new Set(['isk', 'ugx', 'huf', 'twd']);
  function expectedMinorUnitExponent(currency) {
    if (TWO_DECIMAL.has(currency)) {
      return 2;
    }
    if (ZERO_DECIMAL.has(currency)) {
      return 0;
    }
    const isoDigits = new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).resolvedOptions().maximumFractionDigits;
    return isoDigits === 3 ? 3 : 2;
  }
  function nonnegativeInteger(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }
  function validMoneyRows(rows, fields) {
    if (!Array.isArray(rows)) {
      return false;
    }
    const seen = new Set();
    return rows.every(row => {
      if (
        typeof row?.currency !== 'string' ||
        !/^[a-z]{3}$/.test(row.currency) ||
        seen.has(row.currency) ||
        row.minorUnitExponent !== expectedMinorUnitExponent(row.currency) ||
        !fields.every(field => Number.isSafeInteger(row[field]))
      ) {
        return false;
      }
      seen.add(row.currency);
      return true;
    });
  }
  function hasCoverage(data) {
    return (
      data?.coverage?.complete === true &&
      Number.isSafeInteger(data.coverage.maxPagesPerList) &&
      data.coverage.maxPagesPerList > 0 &&
      ['charges', 'subscriptions', 'customers'].every(name => {
        const list = data.coverage.lists?.[name];
        return (
          list?.complete === true &&
          nonnegativeInteger(list.rows) &&
          Number.isInteger(list.pages) &&
          list.pages >= 1 &&
          list.pages <= data.coverage.maxPagesPerList
        );
      })
    );
  }
  function hasWindow(window) {
    return (
      window?.basis === 'charge_created_at' &&
      nonnegativeInteger(window.from) &&
      nonnegativeInteger(window.to) &&
      window.to - window.from === 30 * 86400
    );
  }
  function validSubscriptions(breakdown, total) {
    const statuses = [
      'active',
      'trialing',
      'past_due',
      'canceled',
      'incomplete',
      'incomplete_expired',
      'paused',
      'unpaid',
      'other',
    ];
    return (
      statuses.every(key => nonnegativeInteger(breakdown?.[key])) &&
      statuses.reduce((sum, key) => sum + breakdown[key], 0) === total
    );
  }
  function hasCompleteReport(data) {
    if (
      data?.reportAvailable !== true ||
      data.status !== 'complete' ||
      !hasCoverage(data) ||
      !hasWindow(data.window)
    ) {
      return false;
    }
    if (
      !validMoneyRows(data.chargeTotals, ['grossMinor', 'refundedMinor', 'netMinor']) ||
      !validMoneyRows(data.balanceTotals, ['availableMinor', 'pendingMinor'])
    ) {
      return false;
    }
    if (
      !data.chargeTotals.every(
        row =>
          row.grossMinor >= 0 &&
          row.refundedMinor >= 0 &&
          row.refundedMinor <= row.grossMinor &&
          row.netMinor === row.grossMinor - row.refundedMinor
      )
    ) {
      return false;
    }
    const breakdown = data.subscriptionBreakdown;
    return (
      validSubscriptions(breakdown, data.coverage.lists.subscriptions.rows) &&
      data.activeSubscriptions === breakdown.active &&
      nonnegativeInteger(data.successfulCharges) &&
      nonnegativeInteger(data.totalCharges) &&
      data.successfulCharges <= data.totalCharges &&
      data.chargeTotals.length <= data.successfulCharges &&
      (data.successfulCharges === 0 || data.chargeTotals.length > 0) &&
      data.totalCharges === data.coverage.lists.charges.rows &&
      data.newCustomers === data.coverage.lists.customers.rows
    );
  }
  function reportState(data) {
    if (hasCompleteReport(data)) {
      return 'available';
    }
    if (data?.status === 'not_configured' && data.available === false) {
      return 'disabled';
    }
    if (data?.status === 'incomplete' && data.reportAvailable === false) {
      return 'partial';
    }
    if (data?.status === 'unavailable') {
      return 'unavailable';
    }
    return 'unknown';
  }
  // Preserve integer minor units, with no implicit conversion.
  function formatMoney(currency, minorUnitExponent, amountMinor) {
    const factor = 10n ** BigInt(minorUnitExponent);
    const abs = BigInt(Math.abs(amountMinor));
    const whole = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(abs / factor);
    const decimals = minorUnitExponent
      ? `.${String(abs % factor).padStart(minorUnitExponent, '0')}`
      : '';
    const prefix = currency === 'gbp' ? '£' : `${currency.toUpperCase()} `;
    return `${amountMinor < 0 ? '-' : ''}${prefix}${whole}${decimals}`;
  }
  function formatRows(rows, field, empty) {
    return rows.length
      ? rows.map(row => formatMoney(row.currency, row.minorUnitExponent, row[field]))
      : [empty];
  }
  const api = { hasCompleteReport, reportState, formatMoney, formatRows };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.AdminStripeReporting = api;
  }
})();

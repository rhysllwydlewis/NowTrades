'use strict';
// Simulation controls only; these flags never describe a real provider or registry.
function integrationStatus() {
  return {
    provider: process.env.EXCHANGE_SANDBOX_PROVIDER_PAUSED === 'true' ? 'unavailable' : 'sandbox',
    registry: process.env.EXCHANGE_SANDBOX_REGISTRY_PAUSED === 'true' ? 'unavailable' : 'sandbox',
  };
}
const registry = new Set([
  'VERIFY_ORG',
  'VERIFY_HOLDING',
  'RECHECK_HOLDING',
  'SUBMIT_EVIDENCE',
  'REVIEW_TRANSFER',
  'MATCH',
]);
function assertAvailable(type) {
  const status = integrationStatus();
  if (
    (type.startsWith('PROVIDER_') || type === 'OPEN_ESCROW') &&
    status.provider === 'unavailable'
  ) {
    throw Object.assign(new Error('Sandbox provider unavailable. No financial action occurred.'), {
      status: 409,
      code: 'PROVIDER_OUTAGE',
    });
  }
  if (registry.has(type) && status.registry === 'unavailable') {
    throw Object.assign(
      new Error('Sandbox registry checks unavailable. No transfer was confirmed.'),
      { status: 409, code: 'REGISTRY_OUTAGE' }
    );
  }
}
module.exports = { integrationStatus, assertAvailable };

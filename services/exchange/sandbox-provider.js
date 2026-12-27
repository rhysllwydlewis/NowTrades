'use strict';
// Operator/acceptance harness ONLY. There is no HTTP mount, outbound request,
// key, funds facility or registry operation. Feed one synthetic JSON event over
// stdin into the explicitly enabled non-production sandbox.
const domain = require('../../lib/exchange-domain');
const { createStore } = require('./store');
const TYPES = new Set([
  'PROVIDER_ACCEPTED',
  'PROVIDER_DECLINED',
  'PROVIDER_FUNDED',
  'PROVIDER_RELEASE_PENDING',
  'PROVIDER_DISPUTE_RESOLVED',
  'PROVIDER_SELLER_PAID',
  'PROVIDER_SETTLED',
  'PROVIDER_REFUNDED',
]);
async function ingestFixture(store, event, { now = new Date().toISOString() } = {}) {
  if (
    !['test', 'development'].includes(process.env.NODE_ENV) ||
    process.env.EXCHANGE_MODE !== 'sandbox' ||
    process.env.EXCHANGE_SIMULATOR !== 'enabled'
  ) {
    throw Error('Enable the isolated non-production sandbox simulator explicitly.');
  }
  if (
    !event ||
    event.mode !== 'sandbox' ||
    !TYPES.has(event.type) ||
    typeof event.idempotencyKey !== 'string'
  ) {
    throw Error('A typed sandbox event with a unique event ID is required.');
  }
  require('./availability').assertAvailable(event.type);
  const { result } = await store.change(data => {
    const out = domain.applyCommand(
      data.domain,
      { id: 'sandbox-provider-fixture', role: 'provider' },
      event,
      { now }
    );
    return {
      data: { ...data, domain: out.state },
      result: out.result,
      unchanged: out.state === data.domain,
    };
  });
  return result;
}
async function run() {
  if (
    !['development', 'test'].includes(process.env.NODE_ENV) ||
    process.env.EXCHANGE_MODE !== 'sandbox' ||
    process.env.EXCHANGE_SIMULATOR !== 'enabled'
  ) {
    throw Error('This command requires a non-production sandbox with the simulator enabled.');
  }
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (Buffer.byteLength(input) > 8192) {
      throw Error('Fixture exceeds size limit.');
    }
  }
  const receipt = await ingestFixture(createStore(), JSON.parse(input));
  process.stdout.write(
    `${JSON.stringify({ mode: 'sandbox', id: receipt.id, status: receipt.status })}\n`
  );
}
if (require.main === module) {
  run()
    .catch(err => {
      process.stderr.write(`Synthetic event refused: ${err.message}\n`);
      process.exitCode = 1;
    })
    .finally(() => require('../../db').close());
}
module.exports = { ingestFixture };

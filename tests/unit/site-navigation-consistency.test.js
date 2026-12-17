'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('all NowTrades website templates satisfy the navigation and footer source contract', () => {
  // Run through Node directly because the current DOM parser depends on ESM packages,
  // which Jest's CommonJS transform does not load from node_modules.
  const gate = path.resolve(__dirname, '../../scripts/qa/site-navigation.contract.cjs');
  try {
    execFileSync(process.execPath, ['--test', '--test-reporter=dot', gate], {
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(error.stdout || error.stderr || error.message);
  }
}, 20000);

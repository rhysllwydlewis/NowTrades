'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('private local Exchange menu and account-switch regression scenarios', () => {
  // jsdom 28 uses ESM dependencies that cannot be loaded by this Jest runtime.
  // Execute the actual browser scripts with Node, like the other DOM suites.
  const output = execFileSync(
    process.execPath,
    [
      '--test',
      '--test-reporter=tap',
      path.join(__dirname, '../helpers/exchange-preview-navigation-scenarios.cjs'),
    ],
    { encoding: 'utf8', timeout: 60000 }
  );
  expect(output).toMatch(/# fail 0/);
  expect(output).toMatch(/# pass 23/);
}, 65000);

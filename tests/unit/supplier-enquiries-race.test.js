'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

test('late enquiry mutations and reads never swap the recipient displayed by the reply form', () => {
  const output = execFileSync(
    process.execPath,
    ['tests/helpers/supplier-enquiries-race-scenario.cjs'],
    {
      cwd: path.join(__dirname, '../..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  expect(JSON.parse(output)).toEqual({
    before: 'Bob',
    after: 'Bob',
    label: 'Reply to Bob',
    locked: true,
    transportNotice: true,
    lockedDraft: true,
    pendingNotice: true,
    acknowledgedOnce: true,
    sameIntent: true,
    staleCardIgnored: true,
    patchCount: 2,
    firstPatch: 'a',
    replyTo: 'b',
    newer: 'Alice',
    updated: true,
    staleDetailIgnored: true,
    noOldSelection: true,
    aliceTextAbsentAfterB: true,
  });
});

'use strict';

const { boundedCronExpression } = require('../../utils/actionPromptCron');

test.each([
  '0 9 * * *',
  '15,45 8-18/2 * JAN-MAR MON-FRI',
  '*/15 * * * 0-6',
  '0 8 1 * *',
  '0 9 * * 1#2',
])('allows an ordinary five-field schedule before calendar validation: %s', cron =>
  expect(boundedCronExpression(cron)).toBe(true)
);

test.each([
  null,
  {},
  '',
  '0 0 9 * * *',
  '*/0 * * * *',
  '0 9 * * *\n',
  `0 9 * * ${'1'.repeat(257)}`,
  'x'.repeat(1025),
  `${Array(65).fill('*').join(',')} 9 * * *`,
])('rejects unbounded or unsupported input before parser use', cron => {
  expect(boundedCronExpression(cron)).toBe(false);
});

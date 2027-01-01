'use strict';

const { emailDateFilter } = require('../../utils/emailReportingDates');

describe('UK email reporting boundaries', () => {
  test.each([
    ['2027-01-01', '2027-01-01T00:00:00.000Z', '2027-01-02T00:00:00.000Z'],
    ['2027-07-10', '2027-07-09T23:00:00.000Z', '2027-07-10T23:00:00.000Z'],
    ['2027-03-28', '2027-03-28T00:00:00.000Z', '2027-03-28T23:00:00.000Z'],
    ['2027-10-31', '2027-10-30T23:00:00.000Z', '2027-11-01T00:00:00.000Z'],
  ])('%s uses the whole UK calendar day', (date, start, end) => {
    expect(emailDateFilter({ fromDate: date, toDate: date })).toEqual({ $gte: start, $lt: end });
  });

  test('exact timestamp callers retain their original inclusive end', () => {
    expect(emailDateFilter({ toDate: '2027-07-10T15:00:00.000Z' })).toEqual({
      $lte: '2027-07-10T15:00:00.000Z',
    });
  });
});

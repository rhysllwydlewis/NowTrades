'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

let result;
beforeAll(() => {
  result = JSON.parse(
    execFileSync(process.execPath, ['tests/helpers/supplier-dashboard-race-scenario.cjs'], {
      cwd: path.join(__dirname, '../..'),
      encoding: 'utf8',
      timeout: 30000,
    })
  );
});

describe('trade dashboard delayed responses and owner deep links', () => {
  test('a late older chart period cannot overwrite the latest selection', () => {
    expect(result.race).toMatchObject({ pressed: '90', subtitle: 'Last 90 days.', busy: null });
  });

  test('a photo deep link opens only once after the owned profile editor becomes ready', () => {
    expect(result.link).toEqual({ before: 0, after: 1, open: true, scrolledToPhotos: true });
    expect(result.cancelledLink).toEqual({
      before: 0,
      after: 0,
      open: false,
      scrolledToPhotos: false,
    });
  });

  test('subscription refresh actually updates billing details and ignores delayed previous-plan data', () => {
    expect(result.billing.original).toContain('Visa ending 1111');
    for (const value of [result.billing.updated, result.staleBilling.updated]) {
      expect(value).toContain('Pro Plus');
      expect(value).toContain('Visa ending 2222');
      expect(value).not.toContain('Visa ending 1111');
    }
  });

  test('an unavailable paid-plan record is honest during a failed payment', () => {
    expect(result.pastDue.plan).toContain('Past due');
    expect(result.pastDue.plan).toContain('Payment failed');
    expect(result.pastDue.plan).toContain('Update payment method');
    expect(result.pastDue.plan).not.toContain('Starter');
    expect(result.pastDue.tile).not.toContain('Starter');
  });

  test('unreported enquiry source counts are not invented as zero', () => {
    expect(result.race.funnel).toContain('2 enquiries');
    expect(result.race.funnel).not.toContain('0 conversations');
    expect(result.race.funnel).not.toContain('0 quote requests');
    expect(result.race.funnel).not.toContain('0 contact messages');
    expect(result.knownBreakdown).toContain('0 quote requests, 2 contact messages');
    expect(result.knownBreakdown).not.toContain('0 conversations');
  });
});

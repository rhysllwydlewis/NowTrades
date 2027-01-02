'use strict';

const e = require('../../public/assets/js/utils/admin-settings-evidence');
const core = {
  registration: true,
  supplierApplications: true,
  reviews: true,
  photoUploads: true,
  supportTickets: true,
};
const flags = {
  ...core,
  pexelsCollage: false,
  requirePackageApproval: true,
  requirePublicCalendarApproval: false,
  marketplaceAvailability: true,
  quoteBooking: false,
  bookingPayments: true,
};
const site = {
  name: 'Fixture',
  tagline: '',
  contactEmail: 'c@example.invalid',
  supportEmail: 's@example.invalid',
};
const signup = { mode: 'popup', enabled: true, delaySeconds: 5 };
const seasonal = {
  settings: { auto: true, manualTheme: null, returnToAutoOn: null, excluded: [] },
  resolved: { theme: 'christmas', source: 'auto' },
  ukDate: '2026-12-20',
  next: { date: '2026-12-27', theme: null },
  occasions: [
    { key: 'christmas', name: 'Christmas', moves: false, start: '2026-12-01', end: '2026-12-26' },
  ],
  chineseNewYearTableEndsIn: 2035,
};
const prompts = {
  missingPackages: true,
  incompleteProfile: false,
  missingPhotos: true,
  uncategorized: false,
  packagesMissingPhotos: true,
};
const email = {
  enabled: false,
  cron: '0 9 * * *',
  cronInvalid: false,
  promptTypes: prompts,
  lastRun: null,
  runHistory: [],
  lastForceRunAt: null,
};

test('site exact fields, not partial/default/coerced, matching draft required', () => {
  expect(e.validSite(site)).toBe(true);
  expect(e.validSite({ name: 'Fixture' })).toBe(false);
  expect(e.validSite({ ...site, supportEmail: 12 })).toBe(false);
  expect(e.matchesSite(site, { ...site, tagline: 'different' })).toBe(false);
  expect(e.matchesSite(site, site)).toBe(true);
});
test('signup exact mode, enabled consistency and delay range', () => {
  expect(e.validSignup(signup)).toBe(true);
  for (const bad of [
    { ...signup, mode: 'unknown' },
    { ...signup, enabled: false },
    { ...signup, delaySeconds: '5' },
    { ...signup, delaySeconds: 301 },
  ])
    expect(e.validSignup(bad)).toBe(false);
  expect(e.matchesSignup(signup, { mode: 'popup', delaySeconds: 6 })).toBe(false);
});
test('feature core policy and all existing editable flags must be confirmed; exact receipt match', () => {
  expect(e.validFeatures(flags)).toBe(true);
  expect(e.validFeatures({ ...flags, registration: false })).toBe(false);
  expect(e.validFeatures({ ...flags, bookingPayments: undefined })).toBe(false);
  expect(e.matchesFeatures({ ...flags, quoteBooking: true }, flags)).toBe(false);
});
test('seasonal read rejects impossible dates, missing/duplicate occasions and inconsistent resolved state', () => {
  expect(e.validSeasonal(seasonal)).toBe(true);
  expect(e.validSeasonal({ ...seasonal, ukDate: '2026-02-30' })).toBe(false);
  expect(e.validSeasonal({ ...seasonal, occasions: [] })).toBe(false);
  expect(
    e.validSeasonal({ ...seasonal, occasions: [...seasonal.occasions, ...seasonal.occasions] })
  ).toBe(false);
  expect(e.validSeasonal({ ...seasonal, resolved: { theme: 'christmas', source: 'manual' } })).toBe(
    false
  );
  expect(
    e.matchesSeasonal(seasonal, {
      auto: true,
      manualTheme: 'ignored',
      returnToAutoOn: '2026-12-24',
      excluded: [],
    })
  ).toBe(true);
  expect(e.matchesSeasonal(seasonal, { ...seasonal.settings, excluded: ['christmas'] })).toBe(
    false
  );
});
test('all five email prompt toggles and cooldown evidence required; no missing fields become on or zero', () => {
  expect(e.validEmailRead(email)).toBe(true);
  expect(e.validEmailRead({ ...email, cronInvalid: true, cron: null })).toBe(false);
  expect(
    e.validEmailRead({ ...email, promptTypes: { ...prompts, uncategorized: undefined } })
  ).toBe(false);
  expect(e.validEmailRead({ ...email, lastForceRunAt: undefined })).toBe(false);
  expect(e.validEmailRead({ ...email, lastForceRunAt: '2026-02-30T10:00:00Z' })).toBe(false);
  expect(
    e.matchesEmailValues(
      { ...email, promptTypes: { ...prompts, packagesMissingPhotos: false } },
      email
    )
  ).toBe(false);
  expect(
    e.validEmailRead({ ...email, runHistory: [{ finishedAt: '2026-02-30T00:00:00Z', sent: 0 }] })
  ).toBe(false);
  expect(e.historyTrigger(null).label).toBe('UNKNOWN');
  expect(e.historyTrigger('missed-run-catchup').label).toBe('CATCH-UP');
  expect(e.validHistoryRow({ finishedAt: '2026-12-20T00:00:00Z', sent: 0 })).toBe(true);
  expect(e.validHistoryRow({ sent: '0' })).toBe(false);
});

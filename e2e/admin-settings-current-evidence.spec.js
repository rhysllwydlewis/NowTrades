import { expect, test } from '@playwright/test';

const flags = {
  registration: true,
  supplierApplications: true,
  reviews: true,
  photoUploads: true,
  supportTickets: true,
  pexelsCollage: false,
  requirePackageApproval: false,
  requirePublicCalendarApproval: false,
  marketplaceAvailability: false,
  quoteBooking: false,
  bookingPayments: false,
};
const prompts = {
  missingPackages: true,
  incompleteProfile: true,
  missingPhotos: true,
  uncategorized: false,
  packagesMissingPhotos: false,
};
const valid = () => ({
  site: {
    name: 'Fixture Site',
    tagline: 'Fixture tagline',
    contactEmail: 'contact@example.invalid',
    supportEmail: 'support@example.invalid',
  },
  'signup-popup': { mode: 'disabled', enabled: false, delaySeconds: 5 },
  'seasonal-theme': {
    settings: { auto: true, manualTheme: null, returnToAutoOn: null, excluded: [] },
    resolved: { theme: 'christmas', source: 'auto' },
    ukDate: '2026-12-20',
    next: { date: '2026-12-27', theme: null },
    occasions: [
      { key: 'christmas', name: 'Christmas', moves: false, start: '2026-12-01', end: '2026-12-26' },
    ],
    chineseNewYearTableEndsIn: 2035,
  },
  features: { ...flags },
  maintenance: {
    enabled: false,
    message: 'Fixture maintenance',
    duration: null,
    expiresAt: null,
    updatedAt: null,
  },
  'email-automation': {
    enabled: false,
    cron: '0 9 * * *',
    cronInvalid: false,
    promptTypes: { ...prompts },
    lastForceRunAt: null,
    lastRun: null,
    runHistory: [],
  },
});
const malformed = () => ({
  site: { name: 'Incomplete' },
  'signup-popup': { mode: 'popup', enabled: false, delaySeconds: 5 },
  'seasonal-theme': { ...valid()['seasonal-theme'], ukDate: '2026-02-30' },
  features: { ...flags, bookingPayments: undefined },
  maintenance: { enabled: 'false' },
  'email-automation': { ...valid()['email-automation'], lastForceRunAt: '2026-02-30T00:00:00Z' },
});

async function fixture(page, baseURL, initial = valid()) {
  const origin = new URL(baseURL).origin;
  const state = { values: initial, match: false, writes: [], unexpected: [] };
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin', verified: true },
        },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-only' } });
    const key = url.pathname.split('/').pop();
    if (url.pathname.includes('/settings/') && Object.hasOwn(state.values, key)) {
      if (request.method() === 'GET') return route.fulfill({ json: state.values[key] });
      if (request.method() !== 'PUT' || key === 'maintenance') {
        state.unexpected.push(url.pathname);
        return route.abort();
      }
      const draft = request.postDataJSON();
      state.writes.push({ key, draft });
      let current = state.values[key];
      if (state.match) {
        if (key === 'signup-popup') current = { ...draft, enabled: draft.mode !== 'disabled' };
        else if (key === 'seasonal-theme') {
          const settings = {
            ...draft,
            manualTheme: draft.auto ? null : draft.manualTheme,
            returnToAutoOn: draft.auto ? null : draft.returnToAutoOn,
          };
          current = {
            ...current,
            settings,
            resolved: {
              theme: draft.auto ? 'christmas' : settings.manualTheme,
              source: draft.auto ? 'auto' : 'manual',
            },
          };
        } else if (key === 'email-automation') current = { ...current, ...draft };
        else current = { ...draft };
        state.values[key] = current;
      }
      if (key === 'seasonal-theme') return route.fulfill({ json: { success: true, ...current } });
      const field = {
        site: 'site',
        'signup-popup': 'signupPopup',
        features: 'features',
        'email-automation': 'actionPrompts',
      }[key];
      return route.fulfill({ json: { success: true, [field]: current } });
    }
    if (request.method() !== 'GET') {
      state.unexpected.push(url.pathname);
      return route.abort();
    }
    return route.fulfill({
      json: { ok: true, items: [], counts: {}, jobs: [], features: {}, runHistory: [] },
    });
  });
  return state;
}

const nav = (page, name) => page.getByRole('link', { name, exact: true }).click();
const status = {
  site: '#siteConfigStatus',
  signup: '#signupPopupStatus',
  seasonal: '#seasonalStatus',
  features: '#featureFlagsStatusText',
  email: '#emailAutomationStatusText',
};
async function unknown(page, id, retry) {
  await expect(page.locator(status[id])).toContainText(/unavailable/i);
  await expect(page.locator(retry)).toBeVisible();
}

test('all six settings forms start read-only on malformed reads, no accidental synthetic writes; explicit current retry unlocks only known cards', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, baseURL, malformed());
  await page.goto('/admin-settings');
  await unknown(page, 'site', '#retrySiteConfig');
  await expect(page.locator('#siteName')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save Site Configuration' })).toBeDisabled();
  await unknown(page, 'signup', '#retrySignupPopup');
  await expect(page.locator('[data-mode="popup"]')).toBeDisabled();
  await expect(page.locator('#signupPopupDelay')).toBeDisabled();
  await unknown(page, 'seasonal', '#retrySeasonalTheme');
  await expect(page.locator('#seasonalAuto')).toBeDisabled();
  await expect(page.locator('#saveSeasonalTheme')).toBeDisabled();

  const recovered = valid();
  state.values.site = recovered.site;
  state.values['signup-popup'] = recovered['signup-popup'];
  state.values['seasonal-theme'] = recovered['seasonal-theme'];
  await page.locator('#retrySiteConfig').click();
  await expect(page.locator('#siteName')).toHaveValue('Fixture Site');
  await expect(page.locator('#siteName')).toBeEnabled();
  await page.locator('#retrySignupPopup').click();
  await expect(page.locator('#signupPopupMode')).toHaveValue('disabled');
  await expect(page.locator('[data-mode="popup"]')).toBeEnabled();
  await page.locator('#retrySeasonalTheme').click();
  await expect(page.locator('#seasonalStatus')).toContainText('Live now: Christmas');
  await expect(page.locator('#seasonalAuto')).toBeEnabled();

  await nav(page, 'Features');
  await unknown(page, 'features', '#retryFeatureFlags');
  await expect(page.locator('#featureQuoteBooking')).toBeDisabled();
  await expect(page.locator('#featureQuoteBooking')).toHaveJSProperty('indeterminate', true);
  state.values.features = recovered.features;
  await page.locator('#retryFeatureFlags').click();
  await expect(page.locator('#featureQuoteBooking')).toBeEnabled();
  await expect(page.locator('#featureRegistration')).toBeDisabled();

  await nav(page, 'Email automation');
  await unknown(page, 'email', '#retryEmailAutomation');
  await expect(page.locator('#emailAutoCron')).toBeDisabled();
  await expect(page.locator('#emailAutoUncategorized')).toBeDisabled();
  await expect(page.locator('#emailAutoDryRun')).toBeDisabled();
  await expect(page.locator('#emailAutoSendNow')).toBeDisabled();
  await page.locator('#emailAutoSendNow').evaluate(el => el.dispatchEvent(new Event('click')));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  state.values['email-automation'] = recovered['email-automation'];
  await page.locator('#retryEmailAutomation').click();
  await expect(page.locator('#emailAutoCron')).toHaveValue('0 9 * * *');
  await expect(page.locator('#emailAutoUncategorized')).toBeEnabled();
  await expect(page.locator('#emailAutoSendNow')).toBeEnabled();
  await page.locator('#emailAutoCron').fill('');
  await expect(page.locator('#saveEmailAutomation')).toBeDisabled();
  await expect(page.locator('#emailAutoDryRun')).toBeDisabled();
  await expect(page.locator('#emailAutoSendNow')).toBeDisabled();
  await page.locator('#emailAutoCron').fill('0 9 * * *');
  await expect(page.locator('#emailAutoDryRun')).toBeEnabled();
  await expect(page.locator('#emailAutoSendNow')).toBeEnabled();

  await nav(page, 'Maintenance');
  await expect(page.locator('#maintenanceStatusText')).toHaveText('Unavailable');
  await expect(page.locator('#maintenanceMode')).toBeDisabled();
  await expect(page.locator('#maintenanceMessage')).toBeDisabled();
  await expect(page.locator('#quickToggleMaintenance')).toBeDisabled();
  expect(state.writes).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test('five existing settings saves keep mismatched drafts read-only, then accept only matching synthetic receipts after explicit current review', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await fixture(page, baseURL);
  await page.goto('/admin-settings');

  await page.locator('#siteName').fill('Edited Site');
  await page.getByRole('button', { name: 'Save Site Configuration' }).click();
  await expect(page.locator(status.site)).toContainText('Save not confirmed');
  await expect(page.locator('#siteName')).toHaveValue('Edited Site');
  await expect(page.locator('#siteName')).toBeDisabled();
  await page.locator('#retrySiteConfig').click();
  await expect(page.locator('#siteName')).toHaveValue('Fixture Site');

  await page.locator('[data-mode="popup"]').click();
  await page.locator('#signupPopupDelay').fill('9');
  await page.locator('#saveSignupPopup').click();
  await expect(page.locator(status.signup)).toContainText('Save not confirmed');
  await expect(page.locator('#signupPopupMode')).toHaveValue('popup');
  await expect(page.locator('#signupPopupDelay')).toBeDisabled();
  await page.locator('#retrySignupPopup').click();
  await expect(page.locator('#signupPopupMode')).toHaveValue('disabled');

  await page.locator('label:has(#seasonalAuto)').click();
  await page.locator('#saveSeasonalTheme').click();
  await expect(page.locator(status.seasonal)).toContainText('Save not confirmed');
  await expect(page.locator('#seasonalAuto')).toBeDisabled();
  await page.locator('#retrySeasonalTheme').click();
  await expect(page.locator('#seasonalAuto')).toBeChecked();

  await nav(page, 'Features');
  await page.locator('label:has(#featureQuoteBooking)').click();
  await page.locator('#saveFeatureFlags').click();
  await expect(page.locator(status.features)).toContainText('Save not confirmed');
  await expect(page.locator('#featureQuoteBooking')).toBeChecked();
  await expect(page.locator('#featureQuoteBooking')).toBeDisabled();
  await page.locator('#retryFeatureFlags').click();
  await expect(page.locator('#featureQuoteBooking')).not.toBeChecked();

  await nav(page, 'Email automation');
  await page.locator('label:has(#emailAutoUncategorized)').click();
  await expect(page.locator('#saveEmailAutomation')).toBeEnabled();
  await expect(page.locator('#emailAutoDryRun')).toBeDisabled();
  await expect(page.locator('#emailAutoSendNow')).toBeDisabled();
  await page.locator('#saveEmailAutomation').click();
  await expect(page.locator(status.email)).toContainText('Save not confirmed');
  await expect(page.locator('#emailAutoUncategorized')).toBeChecked();
  await expect(page.locator('#emailAutoUncategorized')).toBeDisabled();
  await expect(page.locator('#emailAutoSendNow')).toBeDisabled();
  await page.locator('#retryEmailAutomation').click();
  await expect(page.locator('#emailAutoUncategorized')).not.toBeChecked();
  expect(state.writes.map(row => row.key)).toEqual([
    'site',
    'signup-popup',
    'seasonal-theme',
    'features',
    'email-automation',
  ]);

  state.match = true;
  await page.locator('label:has(#emailAutoPackagesMissingPhotos)').click();
  await expect(page.locator('#saveEmailAutomation')).toBeEnabled();
  await expect(page.locator('#emailAutoDryRun')).toBeDisabled();
  await expect(page.locator('#emailAutoSendNow')).toBeDisabled();
  await page.locator('#saveEmailAutomation').click();
  await expect(page.locator(status.email)).toContainText('Email automation settings saved');
  await expect(page.locator('#emailAutoPackagesMissingPhotos')).toBeChecked();
  await expect(page.locator('#emailAutoPackagesMissingPhotos')).toBeEnabled();
  await expect(page.locator('#emailAutoDryRun')).toBeEnabled();
  await expect(page.locator('#emailAutoSendNow')).toBeEnabled();

  await nav(page, 'Features');
  await page.locator('label:has(#featureQuoteBooking)').click();
  await page.locator('#saveFeatureFlags').click();
  await expect(page.locator(status.features)).toContainText('Feature flags saved');
  await expect(page.locator('#featureQuoteBooking')).toBeEnabled();

  await nav(page, 'Website');
  await page.locator('#siteName').fill('Confirmed Site');
  await page.getByRole('button', { name: 'Save Site Configuration' }).click();
  await expect(page.locator(status.site)).toContainText('Site configuration saved');
  await expect(page.locator('#siteName')).toBeEnabled();
  await page.locator('[data-mode="banner"]').click();
  await page.locator('#signupPopupDelay').fill('7');
  await page.locator('#saveSignupPopup').click();
  await expect(page.locator(status.signup)).toContainText('Sign-up popup settings saved');
  await expect(page.locator('#signupPopupDelay')).toBeEnabled();
  await page.locator('label:has(#seasonalAuto)').click();
  await page.locator('#saveSeasonalTheme').click();
  await expect(page.locator('#seasonalStatus')).toContainText('set manually');
  await expect(page.locator('#seasonalAuto')).toBeEnabled();
  expect(state.writes.map(row => row.key)).toEqual([
    'site',
    'signup-popup',
    'seasonal-theme',
    'features',
    'email-automation',
    'email-automation',
    'features',
    'site',
    'signup-popup',
    'seasonal-theme',
  ]);
  expect(state.unexpected).toEqual([]);
});

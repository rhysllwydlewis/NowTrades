import { test, expect } from '@playwright/test';

const origin = 'https://partner-state-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-partners-init.js',
];

test('partner identity unavailable stays read-only; false or raced status receipt never appears successful', async ({
  page,
}) => {
  let partner = {
    id: 'p-fixture',
    refCode: 'FIXTURE',
    identityAvailable: true,
    status: 'active',
    updatedAt: '2026-12-01T08:00:00.000Z',
    createdAt: '2026-12-01T08:00:00.000Z',
    user: { name: 'Current fixture', email: 'fixture@example.invalid' },
    credits: { balance: 20, totalEarned: 20 },
    referralCount: 1,
  };
  const legacy = {
    id: null,
    identityAvailable: false,
    refCode: 'LEGACY',
    status: 'active',
    user: { name: 'Legacy fixture', email: 'legacy@example.invalid' },
    credits: null,
    referralCount: null,
    qualifiedCount: null,
  };
  const writes = [];
  let includeLegacy = true;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-partners')
      return route.fulfill({ path: 'public/admin-partners.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/partners')
      return route.fulfill({ json: { items: includeLegacy ? [partner, legacy] : [partner] } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (url.pathname === '/api/v1/admin/partners/p-fixture/status') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      if (writes.length === 1) return route.fulfill({ json: { ok: false, status: 'disabled' } });
      if (writes.length === 2)
        return route.fulfill({
          status: 409,
          json: { error: 'Partner changed. Refresh and try again.' },
        });
      if (payload.expectedUpdatedAt !== partner.updatedAt)
        return route.fulfill({
          status: 409,
          json: { error: 'Partner changed. Refresh and try again.' },
        });
      partner = { ...partner, status: payload.status, updatedAt: '2026-12-01T09:00:00.000Z' };
      return route.fulfill({
        json: {
          ok: true,
          partnerId: partner.id,
          changed: true,
          status: partner.status,
          updatedAt: partner.updatedAt,
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-partners`);
  const legacyRow = page.locator('#partners-tbody tr').filter({ hasText: 'Legacy fixture' });
  await expect(legacyRow).toContainText('Partner ID unavailable');
  await expect(legacyRow.getByRole('button')).toHaveCount(0);
  await expect(page.locator('#count-total')).toHaveText('2');
  await expect(page.locator('#count-active')).toHaveText('2');
  await expect(page.locator('#count-referrals')).toHaveText('Unavailable');
  await expect(page.locator('#count-credits')).toHaveText('Unavailable');
  await expect(page.getByText('Credit Balance', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.locator('#count-credits')).toBeVisible();
  for (const id of ['#count-credits', '#count-referrals']) {
    expect(await page.locator(id).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  const row = page.locator('#partners-tbody tr').filter({ hasText: 'Current fixture' });
  const toast = page.locator('#partner-toast');
  // Both filters can be cleared together without losing the displayed rows.
  await page.locator('#partnerSearch').fill('No fixture matches this');
  await page.locator('#statusFilter').selectOption('disabled');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('#partnerSearch')).toHaveValue('');
  await expect(page.locator('#statusFilter')).toHaveValue('');
  await expect(row).toBeVisible();
  await expect(legacyRow).toBeVisible();
  expect(writes).toEqual([]);
  async function disable() {
    await row.getByRole('button', { name: 'Disable Current fixture' }).click();
    await page.getByRole('button', { name: 'Disable', exact: true }).click();
  }
  await disable();
  await expect(toast).toContainText('could not be confirmed');
  await expect(toast).toHaveClass(/partner-toast--error/);
  await expect(row.getByRole('button', { name: 'Disable Current fixture' })).toBeVisible();
  await disable();
  await expect(toast).toContainText('Partner changed');
  await expect(row.getByRole('button', { name: 'Disable Current fixture' })).toBeVisible();
  await disable();
  await expect(toast).toContainText('disabled successfully');
  await expect(row.getByRole('button', { name: 'Enable Current fixture' })).toBeVisible();
  await row.getByRole('button', { name: 'Enable Current fixture' }).click();
  await expect(toast).toContainText('enabled successfully');
  await expect(row.getByRole('button', { name: 'Disable Current fixture' })).toBeVisible();
  expect(writes[0]).toEqual({
    status: 'disabled',
    expectedStatus: 'active',
    expectedUpdatedAt: '2026-12-01T08:00:00.000Z',
  });
  expect(writes[3]).toEqual({
    status: 'active',
    expectedStatus: 'disabled',
    expectedUpdatedAt: '2026-12-01T09:00:00.000Z',
  });

  includeLegacy = false;
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#count-referrals')).toHaveText('1');
  await expect(page.locator('#count-credits')).toHaveText('20');
  await row.getByRole('button', { name: 'Disable Current fixture' }).click();
  await expect(page.getByRole('button', { name: 'Disable', exact: true })).toBeVisible();
  // Complete a normal list refresh while the existing confirmation is held open.
  partner = { ...partner, updatedAt: '2026-12-01T10:00:00.000Z' };
  await page.locator('#refreshBtn').evaluate(button => button.click());
  await expect(row.getByRole('button', { name: 'Disable Current fixture' })).toBeVisible();
  await page.getByRole('button', { name: 'Disable', exact: true }).click();
  await expect(toast).toContainText('Partner changed');
  expect(writes[4]).toEqual({
    status: 'disabled',
    expectedStatus: 'active',
    expectedUpdatedAt: '2026-12-01T09:00:00.000Z',
  });
  await expect(row.getByRole('button', { name: 'Disable Current fixture' })).toBeVisible();
  partner = { ...partner, referralCount: 0, credits: { balance: 0, totalEarned: 20 } };
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#count-referrals')).toHaveText('0');
  await expect(page.locator('#count-credits')).toHaveText('0');
});

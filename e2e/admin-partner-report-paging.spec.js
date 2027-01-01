import { test, expect } from '@playwright/test';

const origin = 'https://partner-report-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-partners-init.js',
  '/assets/js/pages/admin-partner-campaign-report-init.js',
];

test('campaign report searches the complete dataset, pages summaries and ignores slower old results', async ({
  page,
}) => {
  const requests = [];
  let release;
  let fail = false;
  await page.setViewportSize({ width: 390, height: 844 });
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
    if (url.pathname.endsWith('/campaign-report')) {
      const q = url.searchParams.get('search');
      const referralPage = Number(url.searchParams.get('page'));
      const campaignPage = Number(url.searchParams.get('campaignPage'));
      const partnerPage = Number(url.searchParams.get('partnerPage'));
      requests.push(q);
      if (q === 'slow')
        await new Promise(resolve => {
          release = resolve;
        });
      if (fail) return route.fulfill({ status: 503, json: { error: 'Report unavailable' } });
      const filtered = q !== '';
      const total = filtered ? 1 : 205;
      const groups = filtered ? 1 : 30;
      const meta = (page, total) => ({ page, total, totalPages: Math.ceil(total / 25) });
      const summary = {
        partnerName: 'Fixture partner',
        source: 'Fixture source',
        campaign: 'Fixture campaign',
        referrals: total,
        pointsAwarded: 0,
      };
      return route.fulfill({
        json: {
          ok: true,
          totals: {
            referrals: total,
            campaignCount: groups,
            partnerCount: groups,
            pointsAwarded: 0,
          },
          items: [
            {
              partnerName: 'Fixture partner',
              supplierName: filtered ? q : `Page ${referralPage} supplier`,
              source: 'Fixture source',
            },
          ],
          campaignSummary: [summary],
          partnerSummary: [summary],
          pagination: {
            referrals: meta(referralPage, total),
            campaigns: meta(campaignPage, groups),
            partners: meta(partnerPage, groups),
          },
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(origin + '/admin-partners?tab=report');
  await expect(page.locator('#pcr-referrals-page')).toHaveText('Page 1 of 9 · 205 total');
  await expect(page.locator('#pcr-total-referrals')).toHaveText('205');
  const next = page.locator('#pcr-referrals-next');
  for (let i = 2; i <= 9; i++) {
    await next.click();
    await expect(page.locator('#pcr-referrals-page')).toHaveText(`Page ${i} of 9 · 205 total`);
  }
  await expect(page.locator('#pcr-items-body')).toContainText('Page 9 supplier');
  await page.locator('#pcr-campaigns-next').click();
  await expect(page.locator('#pcr-campaigns-page')).toHaveText('Page 2 of 2 · 30 total');
  await expect(page.locator('#pcr-referrals-page')).toHaveText('Page 9 of 9 · 205 total');
  await page.locator('#pcr-partners-next').click();
  await expect(page.locator('#pcr-partners-page')).toHaveText('Page 2 of 2 · 30 total');
  const search = page.getByRole('searchbox', { name: 'Search campaign report' });
  await search.fill('slow');
  await expect.poll(() => Boolean(release)).toBeTruthy();
  await search.fill('Oldest fixture');
  await expect(page.locator('#pcr-referrals-page')).toHaveText('Page 1 of 1 · 1 total');
  await expect(page.locator('#pcr-items-body')).toContainText('Oldest fixture');
  await expect(page.locator('#pcr-total-referrals')).toHaveText('1');
  await expect(page.locator('#pcr-campaigns-page')).toHaveText('Page 1 of 1 · 1 total');
  release();
  await expect(page.locator('#pcr-items-body')).not.toContainText('slow');
  fail = true;
  await page.locator('#pcr-refresh').click();
  await expect(page.locator('#pcr-items-body')).toContainText('Report unavailable');
  await expect(page.locator('#pcr-total-referrals')).toHaveText('—');
  await expect(next).toBeDisabled();
  expect(requests).toContain('Oldest fixture');
});

test('selected partner transaction and referral pages retain independent position and focus', async ({
  page,
}) => {
  const partner = {
    id: 'fixture-partner',
    refCode: 'FIXTURE',
    identityAvailable: true,
    status: 'active',
    user: { name: 'Fixture ledger owner', email: 'owner@example.invalid' },
    credits: { balance: 220, totalEarned: 220 },
    referralCount: 22,
  };
  const transactions = Array.from({ length: 22 }, (_, n) => ({
    id: `txn-${n}`,
    type: 'ADJUSTMENT',
    amount: 10,
    notes: `Fixture transaction ${n + 1}`,
    createdAt: '2027-01-01T00:00:00Z',
  }));
  const referrals = transactions.map((_, n) => ({
    supplierName: `Fixture referral ${n + 1}`,
    supplierCreatedAt: '2027-01-01T00:00:00Z',
  }));
  const reads = [];
  await page.setViewportSize({ width: 390, height: 844 });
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
      return route.fulfill({ json: { items: [partner] } });
    if (url.pathname.endsWith('/fixture-partner')) {
      const transactionPage = Number(url.searchParams.get('transactionPage'));
      const referralPage = Number(url.searchParams.get('referralPage'));
      reads.push({ transactionPage, referralPage });
      return route.fulfill({
        json: {
          partner,
          credits: {
            balance: 220,
            transactions: transactions.slice((transactionPage - 1) * 20, transactionPage * 20),
          },
          referrals: referrals.slice((referralPage - 1) * 20, referralPage * 20),
          pagination: {
            transactions: { page: transactionPage, total: 22, totalPages: 2 },
            referrals: { page: referralPage, total: 22, totalPages: 2 },
          },
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(origin + '/admin-partners');
  const opener = page.getByRole('button', { name: 'View Fixture ledger owner' });
  await expect(opener).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search partners' });
  await search.fill(' fixture-partner ');
  await expect(opener).toBeVisible();
  await page.locator('#statusFilter').selectOption('disabled');
  await expect(opener).toHaveCount(0);
  await page.locator('#statusFilter').selectOption('active');
  await expect(opener).toBeVisible();
  await search.fill('not a partner');
  await expect(opener).toHaveCount(0);
  await search.fill('owner@example');
  await expect(opener).toBeVisible();
  await opener.click();
  const panel = page.locator('#partner-detail-panel');
  const tx = panel.getByRole('navigation', { name: 'Transaction pages' });
  const refs = panel.getByRole('navigation', { name: 'Referral pages' });
  await expect(tx).toContainText('Page 1 of 2 · 22 total');
  await expect(refs).toContainText('Page 1 of 2 · 22 total');
  await tx.getByRole('button', { name: 'Next' }).click();
  await expect(tx).toContainText('Page 2 of 2 · 22 total');
  await expect(panel).toContainText('Fixture transaction 21');
  await expect(tx.getByRole('button', { name: 'Previous' })).toBeFocused();
  await expect(refs).toContainText('Page 1 of 2');
  await refs.getByRole('button', { name: 'Next' }).click();
  await expect(refs).toContainText('Page 2 of 2 · 22 total');
  await expect(panel).toContainText('Fixture referral 21');
  await expect(tx).toContainText('Page 2 of 2');
  await tx.getByRole('button', { name: 'Previous' }).click();
  await expect(tx).toContainText('Page 1 of 2');
  await expect(refs).toContainText('Page 2 of 2');
  await page.locator('#close-detail-btn').click();
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();
  expect(reads).toEqual([
    { transactionPage: 1, referralPage: 1 },
    { transactionPage: 2, referralPage: 1 },
    { transactionPage: 2, referralPage: 2 },
    { transactionPage: 1, referralPage: 2 },
  ]);
});

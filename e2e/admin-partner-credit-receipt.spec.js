import { test, expect } from '@playwright/test';

const origin = 'https://partner-credit-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-partners-init.js',
];

test('credit form rejects changing numeric text and retries an unconfirmed exact receipt after reload', async ({
  page,
}) => {
  const writes = [];
  const partner = {
    id: 'p-fixture',
    refCode: 'FIXTURE',
    identityAvailable: true,
    status: 'active',
    user: { name: 'Current fixture', email: 'fixture@example.invalid' },
    credits: { balance: 20, totalEarned: 20 },
    referralCount: 1,
  };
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
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (url.pathname === '/api/v1/admin/partners/p-fixture/credits') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      if (writes.length === 1) return route.fulfill({ json: { ok: true } });
      return route.fulfill({
        json: {
          ok: true,
          requestId: payload.requestId,
          partnerId: 'p-fixture',
          balanceBefore: 20,
          balanceAfter: 20 + payload.amount,
          replayed: true,
          transaction: {
            id: 'synthetic-ledger-receipt',
            partnerId: 'p-fixture',
            type: 'ADJUSTMENT',
            amount: payload.amount,
          },
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-partners`);
  const open = () =>
    page.getByRole('button', { name: 'Adjust credits for Current fixture' }).click();
  const amount = page.locator('#credit-amount');
  const notes = page.locator('#credit-notes');
  const status = page.locator('#credit-modal-status');
  const submit = page.locator('#credit-modal-submit');
  await open();
  await notes.fill('Synthetic reason for exact adjustment');
  for (const raw of ['1e3', '1.5', '10001']) {
    await amount.fill(raw);
    await submit.click();
    await expect(status).toBeVisible();
    expect(writes).toHaveLength(0);
  }
  await amount.fill('1000');
  await submit.click();
  await expect(
    page.getByText('Add 1,000 points to Current fixture.', { exact: false })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add points', exact: true }).click();
  await expect(status).toContainText('receipt is unconfirmed');
  expect(writes).toHaveLength(1);
  expect(writes[0].amount).toBe(1000);
  expect(writes[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  // A browser reload retains the pending ID, not the raw private note.
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(
    'Synthetic reason for exact adjustment'
  );
  await page.reload();
  await open();
  await expect(amount).toHaveValue('1000');
  await expect(notes).toHaveValue('');
  await expect(status).toContainText('earlier adjustment has no confirmed receipt');
  await notes.fill('Different note');
  await submit.click();
  await expect(status).toContainText('original amount and audit note');
  expect(writes).toHaveLength(1);
  await notes.fill('Synthetic reason for exact adjustment');
  await submit.click();
  await page.getByRole('button', { name: 'Add points', exact: true }).click();
  await expect(page.locator('#partner-toast')).toContainText(
    'Credit adjustment (+1000) already recorded. Balance then: 20 → 1,020 points.'
  );
  await expect(page.locator('#credit-modal-overlay')).toBeHidden();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

async function contextFixture(page) {
  let balance = 20;
  let detailReads = 0;
  const writes = [];
  const partner = () => ({
    id: 'p-context',
    refCode: 'CONTEXT',
    identityAvailable: true,
    status: 'active',
    user: { name: 'Context fixture', email: 'context@example.invalid' },
    credits: { balance, totalEarned: balance },
    referralCount: 0,
  });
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
      return route.fulfill({ json: { items: [partner()] } });
    if (url.pathname === '/api/admin/partners/p-context') {
      detailReads++;
      return route.fulfill({
        json: {
          partner: partner(),
          credits: {
            balance,
            transactions: writes.map(payload => ({
              type: 'ADJUSTMENT',
              amount: payload.amount,
              notes: payload.notes,
              createdAt: '2027-01-01T12:00:00Z',
            })),
          },
          referrals: [],
          pagination: {
            transactions: { page: 1, total: writes.length, totalPages: 1 },
            referrals: { page: 1, total: 0, totalPages: 1 },
          },
        },
      });
    }
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (url.pathname === '/api/v1/admin/partners/p-context/credits') {
      const payload = route.request().postDataJSON();
      const before = balance;
      writes.push(payload);
      balance += payload.amount;
      return route.fulfill({
        json: {
          ok: true,
          requestId: payload.requestId,
          partnerId: 'p-context',
          balanceBefore: before,
          balanceAfter: balance,
          replayed: false,
          transaction: {
            id: 'synthetic-context-ledger',
            partnerId: 'p-context',
            type: 'ADJUSTMENT',
            amount: payload.amount,
          },
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-partners`);
  return { writes, getDetailReads: () => detailReads };
}

async function submitContextCredit(page) {
  await page.locator('#credit-amount').fill('7');
  await page.locator('#credit-notes').fill('Synthetic credit context audit');
  await page.locator('#credit-modal-submit').click();
  await page.getByRole('button', { name: 'Add points', exact: true }).click();
}

test('credit drawer keeps its exact context on cancel and refreshes the same partner after a confirmed receipt', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await contextFixture(page);
  const panel = page.locator('#partner-detail-panel');
  const adjust = panel.getByRole('button', { name: 'Adjust Credits', exact: true });
  const overlay = page.locator('#credit-modal-overlay');
  await page.getByRole('button', { name: 'View Context fixture' }).click();
  await expect(adjust).toBeVisible();
  await adjust.click();
  await expect(overlay).toBeVisible();
  await page.locator('#credit-modal-cancel').click();
  await expect(panel).toBeVisible();
  await expect(adjust).toBeFocused();
  expect(fixture.getDetailReads()).toBe(1);
  await adjust.click();
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
  await expect(adjust).toBeFocused();
  expect(fixture.writes).toHaveLength(0);

  await adjust.click();
  await page.locator('#credit-amount').fill('7');
  await page.locator('#credit-notes').fill('Synthetic credit context audit');
  await page.locator('#credit-modal-submit').click();
  await expect(page.getByRole('button', { name: 'Add points', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay).toBeVisible();
  await expect(page.locator('#credit-amount')).toHaveValue('7');
  expect(fixture.writes).toHaveLength(0);
  await submitContextCredit(page);
  await expect(overlay).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Synthetic credit context audit');
  await expect(panel).toContainText('27');
  await expect(adjust).toBeFocused();
  expect(fixture.getDetailReads()).toBe(2);
  expect(fixture.writes).toHaveLength(1);
});

test('list credit cancel and confirmed finish restore focus to the same list control without opening a drawer', async ({
  page,
}) => {
  const fixture = await contextFixture(page);
  const credit = page.getByRole('button', { name: 'Adjust credits for Context fixture' });
  const panel = page.locator('#partner-detail-panel');
  await credit.click();
  await page.locator('#credit-modal-cancel').click();
  await expect(credit).toBeFocused();
  await expect(panel).toBeHidden();
  await credit.click();
  await submitContextCredit(page);
  await expect(page.locator('#credit-modal-overlay')).toBeHidden();
  await expect(page.locator('#partners-tbody')).toContainText('27');
  await expect(credit).toBeFocused();
  await expect(panel).toBeHidden();
  expect(fixture.getDetailReads()).toBe(0);
  expect(fixture.writes).toHaveLength(1);
});

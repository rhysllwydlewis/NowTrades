import { test, expect } from '@playwright/test';

// History must retain UK timestamps regardless of the operator's browser timezone.
test.use({ timezoneId: 'America/New_York' });

const origin = 'https://admin-user-detail-fixture.test';
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-user-detail-init.js'];

test('name-only edit sends no consent fields and a conflicting draft survives the receipt', async ({
  page,
}) => {
  let account = {
    id: 'fixture',
    name: 'Amber',
    email: 'fixture@example.test',
    role: 'customer',
    verified: true,
    marketingOptIn: true,
  };
  const requests = [];
  let forceConflict = false;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-user-detail')
      return route.fulfill({ path: 'public/admin-user-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/users/fixture') {
      if (route.request().method() === 'PUT') {
        const submitted = route.request().postDataJSON();
        requests.push(submitted);
        if (forceConflict)
          return route.fulfill({
            status: 409,
            json: { error: 'These fields changed since you opened the form: Name.' },
          });
        const { expectedFields, ...changes } = submitted;
        account = { ...account, ...changes };
        return route.fulfill({ json: { success: true, message: 'User updated successfully' } });
      }
      return route.fulfill({ json: account });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin-user-detail?id=fixture`);
  await expect(page.getByLabel('Marketing opt-in', { exact: true })).toBeChecked();
  // A newer opt-out arrives after this staff member opened the form.
  account.marketingOptIn = false;
  await page.getByLabel('Name', { exact: true }).fill('Amber renamed');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByLabel('Marketing opt-in', { exact: true })).not.toBeChecked();
  expect(requests).toEqual([{ name: 'Amber renamed', expectedFields: { name: 'Amber' } }]);
  forceConflict = true;
  await page.getByLabel('Name', { exact: true }).fill('Amber draft');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.locator('#userEditFeedback')).toContainText('Name.');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Amber draft');
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  expect(requests[1]).toEqual({ name: 'Amber draft', expectedFields: { name: 'Amber renamed' } });
});

test('account detail keeps one identity heading and compact history at all widths', async ({
  page,
}) => {
  const name = 'Fixture-' + 'LongName'.repeat(12);
  const email = 'fixture+history@example.test';
  const account = {
    id: 'fixture',
    name,
    email,
    role: 'support',
    verified: true,
    signupMethod: 'google',
    authProvider: 'google',
    verificationMethod: 'google',
    hasGoogleLink: true,
    googleLinkedAt: '2026-12-01T10:00:00Z',
    hasFacebookLink: false,
    facebookLinkedAt: 'invalid legacy timestamp',
    verifiedAt: '2026-12-01T10:00:00Z',
    verifiedBy: { type: 'provider', provider: 'google' },
    lastVerificationEmailLogId: 'verification-fixture',
    lastVerificationEmailPostmarkMessageId: 'receipt-fixture',
    subscriptionView: {
      account: {
        tier: 'pro_plus',
        source: 'billing',
        state: 'active',
        expiresAt: '2099-01-01T00:00:00Z',
      },
      manual: { tier: 'pro', state: 'active', expiresAt: null },
      tradeGrantStatus: 'confirmed',
    },
  };
  let fail = false;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-user-detail')
      return route.fulfill({ path: 'public/admin-user-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/users/fixture')
      return fail
        ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
        : route.fulfill({ json: account });
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-user-detail');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('User details');
  fail = true;
  await page.goto(origin + '/admin-user-detail?id=fixture');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('User details unavailable');
  fail = false;
  await page.goto(origin + '/admin-user-detail?id=fixture');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.getByText('Support', { exact: true })).toBeVisible();
  const plan = page
    .locator('.ud-info-item')
    .filter({ has: page.getByText('Subscription', { exact: true }) });
  await expect(plan).toContainText('Pro Plus');
  await expect(plan).toContainText('Stored manual grant: Pro');
  await expect(page.getByRole('heading', { name: 'Account history' })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Protected account' })).toBeVisible();
  await expect(page.locator('#editUserForm')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Email activity' })).toHaveAttribute(
    'href',
    '/admin-emails?recipient=' + encodeURIComponent(email)
  );
  await page.locator('.ud-evidence summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'verification-fixture' })).toHaveAttribute(
    'href',
    '/admin-emails?logId=verification-fixture'
  );
  await expect(page.getByText('receipt-fixture')).toBeVisible();
  const history = page.getByRole('region', { name: 'Account history' });
  const row = label =>
    history.locator('.ud-info-item').filter({ has: page.getByText(label, { exact: true }) });
  await expect(row('Verified at')).toContainText('10:00');
  await expect(row('Google linked')).toContainText('10:00');
  await expect(row('Facebook linked')).toContainText('No · —');
  await expect(history).not.toContainText('Invalid Date');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const scale of ['100%', '200%']) {
      await page.evaluate(scale => {
        document.documentElement.style.fontSize = scale;
      }, scale);
      const dimensions = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        window.innerWidth,
      ]);
      expect(dimensions[0]).toBeLessThanOrEqual(dimensions[1] + 2);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('link', { name: 'verification-fixture' })).toBeVisible();
    }
  }
  account.role = 'customer';
  await page.goto(origin + '/admin-user-detail?id=fixture');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const dimensions = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ]);
    expect(dimensions[0]).toBeLessThanOrEqual(dimensions[1] + 2);
    const save = page.getByRole('button', { name: 'Save Changes' });
    await expect(save).toBeVisible();
    expect((await save.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(page.locator('#changeAccountTypeBtn')).toBeVisible();
    await expect(page.locator('#deleteUserBtn')).toBeVisible();
  }
});

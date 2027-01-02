import { expect, test } from '@playwright/test';

// Every API is intercepted. This test never reaches any real settings or
// supplier write and never reads a live record.
async function policyFixture(page, baseURL, state) {
  const origin = new URL(baseURL).origin;
  const writes = [];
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
        json: { user: { id: 'fixture-staff', role: 'admin', name: 'Staff', verified: true } },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/settings/features') {
      if (request.method() === 'GET') {
        state.reads += 1;
        if (state.read === 'unavailable')
          return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
        return route.fulfill({ json: { autoApproveSupplierVerification: state.read } });
      }
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        writes.push(body);
        if (state.put === 'malformed')
          return route.fulfill({ json: { success: true, features: {} } });
        if (state.put === 'unavailable')
          return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
        if (state.put !== 'different-current') state.read = body.autoApproveSupplierVerification;
        return route.fulfill({
          json: {
            success: true,
            features: { autoApproveSupplierVerification: body.autoApproveSupplierVerification },
            bulkAutoApproved: 37,
            ...state.outcome,
          },
        });
      }
    }
    if (url.pathname === '/api/admin/suppliers' && request.method() === 'GET') {
      state.listReads = (state.listReads || 0) + 1;
      if (state.listRefreshFails && writes.length > 0) {
        return route.fulfill({ status: 503, json: { error: 'Fixture list unavailable' } });
      }
      return route.fulfill({ json: { items: [] } });
    }
    if (request.method() !== 'GET') return route.abort();
    return route.fulfill({ json: { items: [], counts: {}, notifications: [], features: {} } });
  });
  await page.goto('/admin-suppliers');
  return writes;
}

for (const width of [320, 1440]) {
  test(`Trade auto-approval failed or malformed read is unknown and retry is read-only (${width}px)`, async ({
    page,
    baseURL,
  }) => {
    const state = { read: 'unavailable', reads: 0, put: 'unavailable' };
    await page.setViewportSize({ width, height: 900 });
    const writes = await policyFixture(page, baseURL, state);
    const toggle = page.locator('#autoApproveVerificationToggle');
    const label = page.locator('#verificationToggleStateLabel');
    const retry = page.locator('#verificationPolicyRetry');
    await expect(label).toHaveText('Unknown');
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveJSProperty('indeterminate', true);
    await expect(retry).toBeVisible();
    state.read = 'false'; // A string is not a confirmed boolean.
    await retry.click();
    await expect.poll(() => state.reads).toBe(2);
    await expect(label).toHaveText('Unknown');
    await expect(toggle).toBeDisabled();
    state.read = true;
    await retry.click();
    await expect(label).toHaveText('ON');
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await expect(retry).toBeHidden();
    expect(writes).toEqual([]);
    const card = page
      .locator('#autoApproveVerificationToggle')
      .locator('xpath=ancestor::div[contains(@class,"card")][1]');
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  });
}

test('Trade auto-approval confirms only the matching setting, not an unverified affected count', async ({
  page,
  baseURL,
}) => {
  const state = { read: false, reads: 0, put: 'malformed' };
  const writes = await policyFixture(page, baseURL, state);
  const toggle = page.locator('#autoApproveVerificationToggle');
  const label = page.locator('#verificationToggleStateLabel');
  const retry = page.locator('#verificationPolicyRetry');
  const receipt = page.locator('#verificationPolicyReceipt');
  const control = page.locator('label.toggle-switch[for="autoApproveVerificationToggle"]');
  await expect(label).toHaveText('OFF');
  await control.click();
  let dialog = page.getByRole('dialog', { name: 'Turn on auto-approve?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(label).toHaveText('OFF');
  expect(writes).toEqual([]);
  await control.click();
  dialog = page.getByRole('dialog', { name: 'Turn on auto-approve?' });
  await dialog.getByRole('button', { name: 'Turn on' }).click();
  await expect(label).toHaveText('Unknown');
  await expect(toggle).toBeDisabled();
  await expect(retry).toBeVisible();
  await expect(receipt).toContainText('unavailable');
  expect(writes).toEqual([{ autoApproveSupplierVerification: true }]);
  state.read = false;
  await retry.click();
  await expect(label).toHaveText('OFF');
  expect(writes).toHaveLength(1); // No automatic resubmission.
  state.put = 'different-current';
  await control.click();
  await page
    .getByRole('dialog', { name: 'Turn on auto-approve?' })
    .getByRole('button', { name: 'Turn on' })
    .click();
  await expect(label).toHaveText('Unknown'); // Matching PUT, disagrees with current GET.
  await expect(toggle).toBeDisabled();
  await retry.click();
  await expect(label).toHaveText('OFF');
  state.put = 'confirmed';
  await control.click();
  await page
    .getByRole('dialog', { name: 'Turn on auto-approve?' })
    .getByRole('button', { name: 'Turn on' })
    .click();
  await expect(label).toHaveText('ON');
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  await expect(receipt).toHaveText(
    'Setting confirmed. Existing trade approval results are not verified.'
  );
  await expect(receipt).not.toContainText('37');
  expect(writes).toEqual(Array(3).fill({ autoApproveSupplierVerification: true }));
});

const outcomeCases = [
  {
    label: 'complete',
    status: 'complete',
    scanComplete: true,
    attempted: 3,
    confirmed: 3,
    unconfirmedAttempts: 0,
    text: '3 existing trade approvals confirmed.',
  },
  {
    label: 'complete empty',
    status: 'complete',
    scanComplete: true,
    attempted: 0,
    confirmed: 0,
    unconfirmedAttempts: 0,
    text: 'No existing trade approvals were recorded in this run.',
  },
  {
    label: 'partial',
    status: 'partial',
    scanComplete: true,
    attempted: 3,
    confirmed: 1,
    unconfirmedAttempts: 2,
    text: '1 existing trade approval confirmed. 2 attempts unconfirmed.',
  },
  {
    label: 'interrupted',
    status: 'unconfirmed',
    scanComplete: false,
    attempted: 2,
    confirmed: 1,
    unconfirmedAttempts: 1,
    text: '1 existing trade approval confirmed. Remaining results are unconfirmed; the scan did not complete.',
  },
  {
    label: 'unconfirmed',
    status: 'unconfirmed',
    scanComplete: true,
    attempted: 2,
    confirmed: 0,
    unconfirmedAttempts: 2,
    text: 'Existing trade approval results are unconfirmed.',
  },
  {
    label: 'not run',
    status: 'not_run',
    scanComplete: false,
    attempted: 0,
    confirmed: 0,
    unconfirmedAttempts: 0,
    text: 'No new trade approval scan was run.',
  },
  {
    label: 'inconsistent legacy count',
    status: 'complete',
    scanComplete: true,
    attempted: 3,
    confirmed: 3,
    unconfirmedAttempts: 0,
    legacyCount: 37,
    text: 'Existing trade approval results are not verified.',
  },
  {
    label: 'invalid complete outcome',
    status: 'complete',
    scanComplete: true,
    attempted: 3,
    confirmed: 1,
    unconfirmedAttempts: 2,
    text: 'Existing trade approval results are not verified.',
  },
  {
    label: 'malformed numeric receipt',
    status: 'complete',
    scanComplete: true,
    attempted: 3,
    confirmed: '3',
    unconfirmedAttempts: 0,
    text: 'Existing trade approval results are not verified.',
  },
  {
    label: 'complete with unavailable list',
    status: 'complete',
    scanComplete: true,
    attempted: 1,
    confirmed: 1,
    unconfirmedAttempts: 0,
    listRefreshFails: true,
    text: '1 existing trade approval confirmed. Trade list could not be refreshed.',
  },
];

for (const [index, outcomeCase] of outcomeCases.entries()) {
  test(`Trade auto-approval displays the ${outcomeCase.label} receipt without another write`, async ({
    page,
    baseURL,
  }) => {
    const { status, scanComplete, attempted, confirmed, unconfirmedAttempts } = outcomeCase;
    const state = {
      read: false,
      reads: 0,
      listReads: 0,
      put: 'confirmed',
      outcome: {
        bulkAutoApproved: outcomeCase.legacyCount ?? confirmed,
        bulkAutoApproval: { status, scanComplete, attempted, confirmed, unconfirmedAttempts },
      },
      listRefreshFails: outcomeCase.listRefreshFails,
    };
    await page.setViewportSize({ width: index % 2 === 0 ? 320 : 1440, height: 900 });
    const writes = await policyFixture(page, baseURL, state);
    const control = page.locator('label.toggle-switch[for="autoApproveVerificationToggle"]');
    const label = page.locator('#verificationToggleStateLabel');
    const receipt = page.locator('#verificationPolicyReceipt');
    await expect(label).toHaveText('OFF');
    await expect(page.locator('#suppliersTableBody')).toContainText('No suppliers found');
    // The existing list initializer and health consistency initializer each read
    // the list. Measure the additional post-confirmation read, not either startup read.
    await expect.poll(() => state.listReads).toBeGreaterThanOrEqual(2);
    const initialListReads = state.listReads;
    await control.click();
    await page
      .getByRole('dialog', { name: 'Turn on auto-approve?' })
      .getByRole('button', { name: 'Turn on' })
      .click();
    await expect(label).toHaveText('ON');
    await expect(receipt).toHaveText(`Setting confirmed. ${outcomeCase.text}`);
    await expect.poll(() => state.listReads).toBe(initialListReads + 1);
    expect(writes).toEqual([{ autoApproveSupplierVerification: true }]);
    await expect(receipt).not.toContainText('37');
    const card = page
      .locator('#autoApproveVerificationToggle')
      .locator('xpath=ancestor::div[contains(@class,"card")][1]');
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (outcomeCase.label === 'complete') {
      await control.click();
      await expect(label).toHaveText('OFF');
      await expect(receipt).toHaveText(
        'Setting confirmed. Previous approvals are unchanged by disabling this setting.'
      );
      expect(writes).toEqual([
        { autoApproveSupplierVerification: true },
        { autoApproveSupplierVerification: false },
      ]);
      expect(state.listReads).toBe(initialListReads + 1);
    }
  });
}

import { test, expect } from '@playwright/test';

const origin = 'https://moderation-policy-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-moderation-init.js',
  '/assets/js/pages/admin-photos-init.js',
  '/assets/js/pages/admin-reviews-init.js',
];

async function fixture(page, multiple = false) {
  const held = {
    id: 'held-1',
    status: 'pending',
    supplierId: 'supplier-1',
    supplierName: 'Synthetic supplier',
    url: '/fixture.png',
    caption: 'Held before policy change',
  };
  const gallery = {
    id: 'gallery-1',
    status: 'approved',
    supplierId: 'supplier-1',
    supplierName: 'Synthetic supplier',
    url: '/gallery.png',
    caption: 'Approved library photo',
  };
  const second = {
    ...held,
    id: 'held-2',
    supplierId: 'supplier-2',
    supplierName: 'Synthetic supplier East',
  };
  const heldPhotos = multiple ? [held, second] : [held];
  const state = { photoAutoApprove: false, autoApproveReviews: false };
  const calls = [];
  let readMode = 'outage';
  let saveMode = 'success';
  let libraryFailure = false;
  let pendingFailure = false;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-moderation')
      return route.fulfill({ path: 'public/admin-moderation.html' });
    if (url.pathname === '/admin-messenger-view')
      return route.fulfill({ path: 'public/admin-messenger-view.html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-admin', role: 'admin' } } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-csrf' } });
    if (url.pathname === '/api/admin/settings/features') {
      if (req.method() === 'PUT') {
        const change = req.postDataJSON();
        calls.push(change);
        Object.assign(state, change);
        if (saveMode === 'unconfirmed')
          return route.fulfill({ json: { success: true, features: {} } });
        return route.fulfill({ json: { success: true, features: state } });
      }
      if (readMode === 'outage')
        return route.fulfill({ status: 500, json: { error: 'Fixture outage' } });
      if (readMode === 'malformed') return route.fulfill({ json: { photoAutoApprove: 'true' } });
      return route.fulfill({ json: state });
    }
    if (url.pathname === '/api/admin/photos/pending') {
      if (pendingFailure) return route.fulfill({ status: 500, json: { error: 'Fixture outage' } });
      return route.fulfill({
        json: {
          success: true,
          photos: heldPhotos,
          count: heldPhotos.length,
          autoApprove: state.photoAutoApprove,
        },
      });
    }
    if (url.pathname === '/api/admin/photos/library') {
      if (libraryFailure) return route.fulfill({ status: 500, json: { error: 'Fixture outage' } });
      return route.fulfill({ json: { success: true, photos: [gallery], count: 1 } });
    }
    if (url.pathname === '/api/admin/suppliers')
      return route.fulfill({
        json: {
          items: [
            { id: 'supplier-1', name: 'Synthetic supplier' },
            ...(multiple ? [{ id: 'supplier-2', name: 'Synthetic supplier East' }] : []),
          ],
        },
      });
    if (url.pathname === '/api/v2/admin/reviews/pending')
      return route.fulfill({
        json: {
          data: [{ id: 'review-1', rating: 3, title: 'Synthetic held review', status: 'pending' }],
        },
      });
    if (url.pathname.endsWith('.png')) return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ json: {} });
  });
  return {
    calls,
    state,
    read: mode => {
      readMode = mode;
    },
    save: mode => {
      saveMode = mode;
    },
    failLibrary: () => {
      libraryFailure = true;
    },
    failPending: () => {
      pendingFailure = true;
    },
  };
}

for (const width of [320, 1440]) {
  test(`photo and review policy failure stays unknown and held work reachable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const f = await fixture(page);
    await page.goto(`${origin}/admin-moderation?tab=photos`);
    const photo = page.locator('#photoAutoApproveToggle');
    const held = page.locator('[data-photo-id="held-1"].photo-queue__item');
    await expect(page.locator('#photoToggleStateLabel')).toHaveText('Unknown');
    await expect(photo).toBeDisabled();
    await expect(photo).toHaveJSProperty('indeterminate', true);
    await expect(held.getByRole('button', { name: 'Approve' })).toBeVisible();
    await expect(page.locator('#photoPolicyRetry')).toBeVisible();
    await page.locator('label[for="photoAutoApproveToggle"].toggle-switch').click({ force: true });
    expect(f.calls).toEqual([]);
    f.read('malformed');
    await page.locator('#photoPolicyRetry').click();
    await expect(page.locator('#photoToggleStateLabel')).toHaveText('Unknown');
    await expect(photo).toBeDisabled();
    f.read('ok');
    await page.locator('#photoPolicyRetry').click();
    await expect(page.locator('#photoToggleStateLabel')).toHaveText('OFF');
    await expect(photo).toBeEnabled();
    await page.locator('label[for="photoAutoApproveToggle"].toggle-switch').click();
    await expect(page.locator('#photoToggleStateLabel')).toHaveText('ON');
    await expect(held.getByRole('button', { name: 'Approve' })).toBeVisible();
    await expect(held.getByRole('button', { name: 'Reject' })).toBeVisible();
    await expect(page.locator('[data-photo-id="gallery-1"].photo-queue__item')).toContainText(
      'In library'
    );
    await expect(
      page.locator('[data-photo-id="gallery-1"].photo-queue__item').getByRole('button')
    ).toHaveCount(0);
    await held.getByRole('checkbox').check();
    await expect(page.locator('#photoBatchCount')).toHaveText('1 selected');
    await expect(page.locator('#photoBatchActionsBar')).toHaveClass(/active/);
    expect(f.calls).toEqual([{ photoAutoApprove: true }]);
    f.read('outage');
    await page.getByRole('tab', { name: 'Reviews' }).click();
    const review = page.locator('#autoApproveToggle');
    await expect(page.locator('#toggleStateLabel')).toHaveText('Unknown');
    await expect(review).toBeDisabled();
    await expect(page.getByText('Synthetic held review')).toBeVisible();
    f.read('ok');
    await page.locator('#reviewPolicyRetry').click();
    await expect(page.locator('#toggleStateLabel')).toHaveText('OFF');
    f.save('unconfirmed');
    await page.locator('label[for="autoApproveToggle"].toggle-switch').click();
    await expect(page.locator('#toggleStateLabel')).toHaveText('Unknown');
    await expect(review).toBeDisabled();
    await expect(page.getByText('Synthetic held review')).toBeVisible();
    await page.locator('#reviewPolicyRetry').click();
    await expect(page.locator('#toggleStateLabel')).toHaveText('ON');
    await expect(review).toBeEnabled();
    expect(f.calls).toEqual([{ photoAutoApprove: true }, { autoApproveReviews: true }]);
  });
}

test('library outage does not hide held photo decisions; queue outage is not empty success', async ({
  page,
}) => {
  const f = await fixture(page);
  f.read('ok');
  f.state.photoAutoApprove = true;
  f.failLibrary();
  await page.goto(`${origin}/admin-moderation?tab=photos`);
  await expect(
    page.getByText('Photo library unavailable. Held photos are shown below.')
  ).toBeVisible();
  await expect(
    page
      .locator('[data-photo-id="held-1"].photo-queue__item')
      .getByRole('button', { name: 'Approve' })
  ).toBeVisible();
  f.failPending();
  await page.getByRole('button', { name: 'Retry photos' }).click();
  await expect(page.getByText('Failed to load held photos.')).toBeVisible();
  await expect(page.getByText('No photos awaiting approval.')).toHaveCount(0);
});

for (const width of [320, 1440]) {
  test(`photo name search and one-business selector are clearly distinct at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const f = await fixture(page, true);
    f.read('ok');
    await page.goto(`${origin}/admin-moderation?tab=photos`);
    const search = page.getByRole('textbox', { name: 'Name contains' });
    const select = page.getByRole('combobox', { name: 'Select one trade business' });
    const rows = page.locator('.photo-queue__item');
    await expect(rows).toHaveCount(2);
    await search.fill('Synthetic supplier');
    await expect(rows).toHaveCount(2);
    await select.fill('Synthetic supplier East');
    await page.getByRole('option', { name: /Synthetic supplier East/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-photo-id', 'held-2');
    await select.fill('');
    await expect(rows).toHaveCount(2);
    expect(f.calls).toEqual([]);
  });

  test(`conversation viewer states its privacy assurance once at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await fixture(page);
    await page.goto(`${origin}/admin-messenger-view`);
    await expect(
      page.getByRole('heading', { name: 'Conversation Viewer', level: 1 })
    ).toBeVisible();
    const assurance = page.getByText(
      'Read-only. Viewing messages does not change participants’ read status.',
      { exact: true }
    );
    await expect(assurance).toHaveCount(1);
    await expect(assurance).toBeVisible();
    await expect(page.getByText(/participant read states are not modified/)).toHaveCount(0);
    await expect(page.getByRole('log', { name: 'Conversation messages' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to Messenger Moderation' })).toBeVisible();
  });
}

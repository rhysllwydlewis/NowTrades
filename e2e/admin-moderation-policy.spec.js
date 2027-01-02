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

for (const decision of ['reject', 'approve']) {
  test(`bulk review ${decision} presents exact server outcomes and keeps existing selections eligible`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: decision === 'reject' ? 320 : 1440, height: 850 });
    const records = [
      { id: 'pending-a', status: 'pending', flagged: false, rating: 3, title: 'Held A' },
      {
        id: 'reported-a',
        status: 'approved',
        approved: true,
        flagged: true,
        rating: 3,
        title: 'Reported A',
      },
      { id: 'pending-b', status: 'pending', flagged: false, rating: 3, title: 'Held B' },
      { id: 'pending-c', status: 'pending', flagged: false, rating: 3, title: 'Held C' },
      {
        id: 'ambiguous',
        status: 'approved',
        approved: false,
        flagged: true,
        rating: 3,
        title: 'Unclear review',
      },
    ];
    const intercepted = [];
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-moderation')
        return route.fulfill({ path: 'public/admin-moderation.html' });
      if (
        scripts.includes(url.pathname) ||
        url.pathname.endsWith('/modal-a11y.js') ||
        url.pathname.startsWith('/assets/css/')
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({ json: { user: { id: 'fixture-admin', role: 'admin' } } });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture-csrf' } });
      if (request.method() === 'POST') {
        const match = /^\/api\/v2\/admin\/reviews\/([^/]+)\/(approve|reject)$/.exec(url.pathname);
        if (!match || match[2] !== decision) return route.abort();
        const id = match[1];
        const reason = decision === 'reject' ? request.postDataJSON()?.reason : undefined;
        intercepted.push({ id, reason });
        if (id === 'pending-b') {
          return route.fulfill({
            json: {
              success: true,
              data: {
                id: 'different-fixture',
                status: decision === 'approve' ? 'approved' : 'rejected',
              },
            },
          });
        }
        const data = {
          ...records.find(row => row.id === id),
          status: decision === 'approve' ? 'approved' : 'rejected',
          approved: decision === 'approve',
          flagged: false,
          ...(reason ? { rejectionReason: reason } : {}),
        };
        return route.fulfill({
          json: {
            success: true,
            data,
            ...(decision === 'approve' && id === 'reported-a' ? { unchanged: true } : {}),
          },
        });
      }
      if (request.method() !== 'GET') return route.abort();
      if (url.pathname === '/api/admin/settings/features')
        return route.fulfill({ json: { autoApproveReviews: false } });
      if (url.pathname === '/api/v2/admin/reviews/pending')
        return route.fulfill({ json: { success: true, data: records, count: records.length } });
      return route.fulfill({ json: {} });
    });
    await page.goto(`${origin}/admin-moderation?tab=reviews`);
    const queue = page.locator('#reviewQueue');
    const ambiguous = queue.locator('[data-review-id="ambiguous"]');
    await expect(ambiguous).toContainText('Unknown');
    await expect(ambiguous.getByRole('checkbox')).toBeEnabled();
    await expect(ambiguous.locator('button[data-action]')).toHaveCount(2);
    for (const id of ['pending-a', 'reported-a', 'pending-b', 'pending-c', 'ambiguous']) {
      await queue.locator(`[data-review-id="${id}"]`).getByRole('checkbox').check();
    }
    const remove = page.locator('#batchApproveBtn');
    const approve = page.locator('#batchRejectBtn');
    const action = decision === 'reject' ? remove : approve;
    await action.click();
    const modal = page.getByRole('dialog', {
      name: decision === 'reject' ? 'Remove / reject selected' : 'Approve / dismiss selected',
    });
    await expect(modal).toContainText('3 held · 1 published and reported · 1 status unknown');
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(intercepted).toEqual([]);
    await expect(page.locator('#batchCount')).toHaveText('5 selected');
    await action.click();
    await modal.getByRole('button', { name: 'Confirm', exact: true }).click();
    const receipt = page.locator('#reviewBatchReceipt');
    await expect(receipt).toContainText(
      decision === 'reject'
        ? '4 confirmed by server · 0 already in state · 1 not confirmed'
        : '3 confirmed by server · 1 already in state · 1 not confirmed'
    );
    await expect(receipt).toContainText(
      decision === 'reject' ? 'Held A: Held review rejected' : 'Held A: Held review approved'
    );
    await expect(receipt).toContainText(
      decision === 'reject'
        ? 'Reported A: Reported review withdrawn'
        : 'Reported A: Already in requested state'
    );
    await expect(receipt).toContainText('Held B: Decision not confirmed');
    await expect(receipt).toContainText(
      decision === 'reject' ? 'Unclear review: Review rejected' : 'Unclear review: Review approved'
    );
    await expect(queue.locator('[data-review-id="pending-b"]').getByRole('checkbox')).toBeChecked();
    await expect(queue.locator('[data-review-id="pending-b"] button[data-action]')).toHaveCount(2);
    await expect(
      queue.locator('[data-review-id="pending-b"] button[data-action]').first()
    ).toBeEnabled();
    await expect(page.locator('#batchCount')).toHaveText('1 selected');
    await expect(action).toBeEnabled();
    expect(intercepted).toEqual(
      records.map(({ id }) => ({
        id,
        reason:
          decision === 'approve'
            ? undefined
            : id === 'reported-a'
              ? 'Review removed following valid report'
              : 'Review rejected by moderator',
      }))
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(
      true
    );
  });
}

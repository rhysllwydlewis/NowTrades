import { test, expect } from '@playwright/test';

const origin = 'https://partner-review-fixture.test';
const api = '/api/admin/partner-abuse/workbench';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-partners-init.js',
  '/assets/js/pages/admin-partner-workbench-init.js',
];

test('staff workbench pages reference-only queues and confirms only the selected appeal review', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const createdAt = '2027-01-01T00:00:00.000Z';
  const rows = Array.from({ length: 27 }, (_, n) => ({
    id: `fixture-${String(n).padStart(2, '0')}`,
    status: 'open',
    createdAt,
  }));
  const record = {
    ...rows[26],
    name: 'Selected fixture applicant',
    email: 'selected@example.invalid',
    message: 'Selected private submission for staff review.',
    internalNote: '',
    updatedAt: createdAt,
  };
  let saved = false;
  const detailReads = [];
  const writes = [];
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-partners')
      return route.fulfill({ path: 'public/admin-partners.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === api) {
      const kind = url.searchParams.get('kind');
      const current = Number(url.searchParams.get('page'));
      if (kind === 'events')
        return route.fulfill({
          json: {
            items: [{ id: 'event-fixture', status: 'reviewed', createdAt }],
            page: 1,
            total: 1,
            totalPages: 1,
          },
        });
      if (kind === 'overrides')
        return route.fulfill({
          json: {
            items: [{ id: 'override-fixture', status: 'expired', createdAt, expiresAt: createdAt }],
            page: 1,
            total: 1,
            totalPages: 1,
          },
        });
      const list = saved ? rows.slice(0, 26) : rows;
      return route.fulfill({
        json: {
          items: list.slice((current - 1) * 25, current * 25),
          page: current,
          total: list.length,
          totalPages: 2,
        },
      });
    }
    if (url.pathname === api + '/appeals/fixture-26') {
      if (request.method() === 'PATCH') {
        writes.push(request.postDataJSON());
        if (writes.length === 1)
          return route.fulfill({ status: 503, json: { error: 'Receipt unavailable' } });
        saved = true;
        return route.fulfill({
          json: {
            ok: true,
            appeal: {
              ...record,
              status: 'resolved',
              internalNote: writes[1].internalNote,
              reviewedBy: 'fixture reviewer',
              reviewedAt: '2027-01-01T01:00:00.000Z',
              updatedAt: '2027-01-01T01:00:00.000Z',
            },
          },
        });
      }
      detailReads.push(record.id);
      return route.fulfill({
        json: {
          appeal: record,
          relatedEvents: [{ id: 'related-fixture', status: 'reviewed', createdAt }],
          relatedEventCount: 1,
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(origin + '/admin-partners?tab=review');
  const queueStatus = page.locator('#prw-queue-status');
  await expect(queueStatus).toHaveText('Page 1 of 2 · 27 total');
  await expect(page.locator('#panel-review')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Selected private submission');
  expect(detailReads).toEqual([]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(queueStatus).toHaveText('Page 2 of 2 · 27 total');
  await page.getByRole('button', { name: 'Review appeal fixture-26' }).click();
  const selected = page.locator('#prw-selected');
  await expect(selected).toContainText('Selected private submission');
  await expect(selected).toContainText('related-fixture');
  expect(detailReads).toEqual(['fixture-26']);
  await selected.getByLabel('Review decision').selectOption('resolved');
  const note = selected.getByLabel('Review note');
  await note.fill('Reviewed the submitted fixture evidence.');
  await selected.getByRole('button', { name: 'Close case' }).click();
  const discard = page.getByRole('dialog', { name: 'Discard review draft?' });
  await discard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(note).toHaveValue('Reviewed the submitted fixture evidence.');
  expect(writes).toHaveLength(0);
  const save = selected.getByRole('button', { name: 'Record review' });
  const confirm = page.getByRole('dialog', { name: 'Record appeal review?' });
  await save.click();
  await expect(confirm).toContainText('does not alter account access');
  await confirm.getByRole('button', { name: 'Keep editing' }).click();
  expect(writes).toHaveLength(0);
  await save.click();
  await confirm.getByRole('button', { name: 'Record review' }).click();
  await expect(page.locator('#prw-review-status')).toContainText('Draft kept');
  await expect(note).toHaveValue('Reviewed the submitted fixture evidence.');
  await save.click();
  await confirm.getByRole('button', { name: 'Record review' }).click();
  await expect(page.locator('#prw-review-status')).toHaveText('Review recorded.');
  await expect(selected).toContainText('fixture reviewer');
  await expect(queueStatus).toHaveText('Page 2 of 2 · 26 total');
  expect(writes).toEqual(
    Array(2).fill({
      status: 'resolved',
      internalNote: 'Reviewed the submitted fixture evidence.',
      expectedStatus: 'open',
      expectedUpdatedAt: createdAt,
    })
  );
  await selected.getByRole('button', { name: 'Close case' }).click();
  await expect(selected).toBeHidden();
  await expect(page.locator('body')).not.toContainText('Selected private submission');
  await page.getByLabel('Queue').selectOption('events');
  await expect(page.locator('#prw-rows')).toContainText('event-fixture');
  await expect(page.locator('#prw-rows button')).toHaveCount(0);
  await page.getByLabel('Queue').selectOption('overrides');
  await expect(page.locator('#prw-rows')).toContainText('override-fixture');
  await expect(page.locator('#prw-rows button')).toHaveCount(0);
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const controls = await page.getByLabel('Queue').boundingBox();
    expect(controls.x).toBeGreaterThanOrEqual(0);
    expect(controls.x + controls.width).toBeLessThanOrEqual(width);
  }
  await page.goto(origin + '/admin-partners?tab=review&appeal=fixture-26');
  await expect(page.locator('#prw-selected')).toContainText('Selected private submission');
  expect(detailReads).toEqual(['fixture-26', 'fixture-26']);
  expect(writes).toHaveLength(2);
});

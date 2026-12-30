import { test, expect } from '@playwright/test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

test('project planner keeps edits through budget changes and reload, isolated by account', async ({
  page,
}, testInfo) => {
  let id = 'synthetic-a';
  const errors = [];
  // Static preview does not run the Socket.IO server. Use its actual packaged client.
  await page.route('**/socket.io/socket.io.min.js', route =>
    route.fulfill({ path: path.resolve('node_modules/socket.io/client-dist/socket.io.min.js') })
  );
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/auth/me')) {
      return route.fulfill({ json: { user: { id, role: 'customer', name: 'Test Customer' } } });
    }
    if (url.pathname.endsWith('/me/plans')) return route.fulfill({ json: { ok: true, plans: [] } });
    if (url.pathname.endsWith('/shortlist')) {
      return route.fulfill({ json: { success: true, data: { items: [] } } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.route(/\/\/[^/]+\/plan$/, route =>
    route.fulfill({ path: path.resolve('public/plan.html') })
  );
  await page.goto('/plan');
  await page.locator('#budget-label').fill('Roof tiles');
  await page.locator('#add-budget').click();
  await expect(page.locator('#plan-budget')).toContainText('Roof tiles');
  await page.locator('#guest-name').fill('Pat');
  await page.locator('#add-guest').click();
  await page.locator('#task-label').fill('Confirm access');
  await page.locator('#add-task').click();
  await page.locator('[data-toggle-task]').check();
  await page.locator('#timeline-item').fill('Site visit');
  await page.locator('#add-timeline').click();
  await page.locator('#plan-notes').fill('=example');
  await page.locator('#save-notes').click();
  await page.reload();
  await expect(page.locator('#plan-progress-percent')).toHaveText('75% complete');
  await expect(page.locator('[data-toggle-task]')).toBeChecked();
  await expect(page.locator('#plan-notes')).toHaveValue('=example');
  for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 850 });
    await page.evaluate(() => window.scrollTo(0, 0));
    if ([320, 768, 1440].includes(width)) {
      await testInfo.attach(`project-plan-${width}`, {
        body: await page.screenshot({
          animations: 'disabled',
          fullPage: true,
          path: testInfo.outputPath(`plan-${width}.png`),
        }),
        contentType: 'image/png',
      });
    }
    const clipped = await page.locator('.plan-list-block button').evaluateAll(
      buttons =>
        buttons.filter(button => {
          const rect = button.getBoundingClientRect();
          const panel = button.closest('.pw-panel').getBoundingClientRect();
          return rect.left < panel.left || rect.right > panel.right;
        }).length
    );
    expect(clipped, `Clipped row action at ${width}px`).toBe(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect.soft(overflow, `Horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
  }
  const download = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const csv = await readFile(await (await download).path(), 'utf8');
  for (const field of ['Roof tiles', 'Pat', 'Confirm access', 'Site visit', "'=example"]) {
    expect(csv).toContain(field);
  }
  id = 'synthetic-b';
  await page.reload();
  await expect(page.locator('#plan-progress-percent')).toHaveText('0% complete');
  await expect(page.locator('#plan-notes')).toHaveValue('');
  await expect(page.locator('#plan-guests')).not.toContainText('Pat');
  expect(errors).toEqual([]);
});

test('canonical saved trades, explicit old list, and an external worksheet change never overwrite device data', async ({
  page,
  context,
  baseURL,
}) => {
  const owner = { id: 'worksheet-user', role: 'customer', name: 'Alex' };
  const key = 'nowtrades_plan_v2:' + owner.id;
  let oldReads = 0;
  let failShortlist = true;
  const oldRaw = JSON.stringify({
    version: 2,
    guests: [{ id: 'old-contact', name: 'Existing contact', role: 'Site lead', notes: 'Keep' }],
    tasks: [],
    timeline: [],
    notes: 'Existing notes',
    futureMetadata: 'keep',
    budgetItems: [],
  });
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.addInitScript(
    ({ key, raw }) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
    },
    { key, raw: oldRaw }
  );
  await page.route(/\/\/[^/]+\/plan$/, route =>
    route.fulfill({ path: path.resolve('public/plan.html') })
  );
  await page.route('**/api/**', route => {
    const req = route.request(),
      endpoint = new URL(req.url()).pathname;
    if (endpoint.endsWith('/auth/me')) return route.fulfill({ json: { user: owner } });
    if (endpoint.endsWith('/me/plans')) return route.fulfill({ json: { ok: true, plans: [] } });
    if (endpoint.endsWith('/shortlist')) {
      expect(req.headers()['x-shortlist-account']).toBe(owner.id);
      return failShortlist
        ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({
            json: {
              success: true,
              data: {
                items: [
                  {
                    id: 'modern-trade',
                    type: 'supplier',
                    name: 'Modern &amp; Sons',
                    href: '/supplier/modern-and-sons--1234567890abcdef',
                  },
                  { id: 'market-listing', type: 'listing', name: 'Not a saved tradesperson' },
                ],
              },
            },
          });
    }
    if (endpoint.endsWith('/api/v1/plan')) {
      oldReads++;
      expect(req.headers()['x-project-account']).toBe(owner.id);
      return route.fulfill({
        json: {
          items: [
            {
              id: 'legacy',
              name: 'Historical trade',
              publicProfilePath: '/supplier/historical--1234567890abcdef',
            },
          ],
        },
      });
    }
    return route.fulfill({ json: { items: [], count: 0, notifications: [], unreadCount: 0 } });
  });
  await page.goto('/plan');
  await expect(page.locator('#plan-progress-percent')).toContainText('checks confirmed');
  await expect(page.locator('#plan-guests')).toContainText('Existing contact');
  await expect(page.locator('#plan-notes')).toHaveValue('Existing notes');
  expect(oldReads).toBe(0);
  failShortlist = false;
  await page.locator('#worksheet-saved-retry').click();
  await expect(
    page.locator('#plan-list').getByRole('link', { name: 'Modern & Sons' })
  ).toHaveAttribute('href', '/supplier/modern-and-sons--1234567890abcdef');
  await expect(page.locator('#plan-list')).not.toContainText('Not a saved tradesperson');
  await expect(page.locator('#plan-progress-percent')).toHaveText('50% complete');
  await page.getByText('Older saved trades', { exact: true }).click();
  await page.locator('#older-plan-load').click();
  await expect(page.locator('#older-plan-list')).toContainText('Historical trade');
  expect(oldReads).toBe(1);
  await expect(page.locator('#plan-progress-percent')).toHaveText('50% complete');
  const otherRaw = JSON.stringify({
    ...JSON.parse(oldRaw),
    notes: 'Newer worksheet from other tab',
  });
  await page.evaluate(({ key, otherRaw }) => localStorage.setItem(key, otherRaw), {
    key,
    otherRaw,
  });
  await page.locator('#plan-notes').fill('Unstored edit');
  await expect(page.locator('#cloud-status')).toContainText('Another tab changed');
  await expect(page.locator('#notes-status')).toHaveText('Unsaved in this tab');
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(otherRaw);
  const download = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const csv = await readFile(await (await download).path(), 'utf8');
  expect(csv).toContain('Unstored edit');
  expect(csv).toContain('Modern & Sons');
  expect(csv).not.toContain('Historical trade');
  await page.reload();
  await expect(page.locator('#plan-notes')).toHaveValue('Newer worksheet from other tab');
});

test('malformed local worksheet is preserved byte-for-byte and offers a local backup without active editing controls', async ({
  page,
  baseURL,
}) => {
  const owner = { id: 'malformed-local', role: 'customer' };
  const raw = '{"version":2,"tasks":[null],"notes":"Undamaged notes"}';
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.addInitScript(
    raw => localStorage.setItem('nowtrades_plan_v2:malformed-local', raw),
    raw
  );
  await page.route(/\/\/[^/]+\/plan$/, route =>
    route.fulfill({ path: path.resolve('public/plan.html') })
  );
  await page.route('**/api/**', route => route.fulfill({ json: { user: owner, items: [] } }));
  await page.goto('/plan');
  await expect(page.locator('#worksheet-access-message')).toContainText('has not been changed');
  await expect(page.locator('#worksheet-content')).toBeHidden();
  await expect(page.locator('#add-task')).toBeHidden();
  const download = page.waitForEvent('download');
  await page.locator('#worksheet-raw-backup').click();
  expect(await readFile(await (await download).path(), 'utf8')).toBe(raw);
  expect(await page.evaluate(() => localStorage.getItem('nowtrades_plan_v2:malformed-local'))).toBe(
    raw
  );
});

test('the project form starts in view on phones and keeps its project fields on desktop', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  await page.route('**/api/**', route => route.fulfill({ json: { user: null } }));
  await page.goto('/start');
  const name = page.getByLabel('Project name', { exact: true });
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(name).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
  }
  await name.fill('Kitchen renovation');
  await page.getByLabel('Project type').selectOption('Handyman');
  await expect(name).toHaveValue('Kitchen renovation');
  await expect(page.getByRole('button', { name: 'Save project' })).toBeEnabled();
});

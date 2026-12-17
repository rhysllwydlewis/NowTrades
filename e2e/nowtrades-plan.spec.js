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
          const panel = button.closest('.card').getBoundingClientRect();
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

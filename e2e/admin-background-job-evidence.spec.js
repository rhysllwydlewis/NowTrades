import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('attention count and filter agree, while an outage survives filter changes and retries', async ({
  page,
}) => {
  const root = path.join(__dirname, '../public');
  const html = fs
    .readFileSync(path.join(root, 'admin-debug.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, '');
  await page.route('**/*', route =>
    new URL(route.request().url()).pathname === '/'
      ? route.fulfill({ contentType: 'text/html', body: html })
      : route.abort()
  );
  await page.goto('http://jobs.test/');
  await page.evaluate(() => {
    const jobs = ['healthy', 'unknown', 'failed', 'unavailable', 'disabled'].map(health => ({
      name:
        health === 'healthy'
          ? 'Community digest · daily'
          : health === 'failed'
            ? 'Community digest · weekly'
            : health,
      schedule: health === 'healthy' ? '0 8 * * *' : health === 'failed' ? '0 8 * * 1' : null,
      timezone: 'Etc/UTC',
      key: health,
      health,
      evidenceState:
        health === 'unavailable'
          ? 'unavailable'
          : health === 'unknown'
            ? 'not-recorded'
            : 'recorded',
      evidenceConfirmedAt: '2026-07-17T12:00:00Z',
    }));
    window.fixtureFails = false;
    window.AdminShared = {
      api: async () => {
        if (window.fixtureFails) throw new Error('fixture unavailable');
        return {
          generatedAt: '2026-07-17T12:00:00Z',
          summary: {
            total: 5,
            healthy: 1,
            attention: 3,
            failed: 1,
            overdue: 0,
            limitedTelemetry: 2,
          },
          jobs,
          evidenceState: 'partial',
          unattributedDigest: [
            { status: 'failed', finishedAt: '2026-07-16T08:00:00Z', source: 'background_job_runs' },
          ],
        };
      },
    };
    document.querySelector('#tab-background-jobs').hidden = false;
  });
  await page.addScriptTag({
    content: fs.readFileSync(
      path.join(root, 'assets/js/pages/admin-debug-background-jobs.js'),
      'utf8'
    ),
  });
  const click = selector => page.locator(selector).evaluate(el => el.click());
  // The isolated telemetry fixture receives the same selection event as the page controller.
  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent('debug-tab-selected', { detail: { name: 'background-jobs' } })
    )
  );
  await expect(page.locator('#bj-jobs-list .bj-job-card')).toHaveCount(5);
  await expect(
    page.locator('#bj-jobs-list .bj-job-card').filter({ hasText: 'Community digest · daily' })
  ).toContainText('Healthy');
  await expect(
    page.locator('#bj-jobs-list .bj-job-card').filter({ hasText: 'Community digest · weekly' })
  ).toContainText('Failed');
  await expect(page.locator('#bj-jobs-list')).toContainText(
    'Historical community digest runs lack'
  );
  await click('[data-filter="attention"]');
  await expect(page.locator('#bj-jobs-list .bj-job-card')).toHaveCount(3);
  await expect(page.locator('#bj-jobs-list')).toContainText('0 8 * * 1');
  await expect(page.locator('.bj-stat--attention .bj-stat-value')).toHaveText('3');
  await expect(page.locator('#bj-jobs-list')).toContainText(
    'Some telemetry sources are unavailable'
  );
  await page.evaluate(() => {
    window.fixtureFails = true;
  });
  await click('#bj-refresh-btn');
  await expect(page.locator('#bj-generated-at')).toContainText('Stale');
  await click('[data-filter="healthy"]');
  await expect(page.locator('#bj-jobs-list')).toContainText('Refresh failed');
  await expect(page.locator('#bj-jobs-list .bj-job-card')).toHaveCount(1);
  await page.evaluate(() => {
    window.fixtureFails = false;
  });
  await click('#bj-refresh-btn');
  await expect(page.locator('#bj-generated-at')).toContainText('Updated');
  await expect(page.locator('#bj-jobs-list')).not.toContainText('Refresh failed');
});

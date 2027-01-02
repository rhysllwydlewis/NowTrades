import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { Query } from 'mingo';
import { COLLECTION, JOB_KEYS, getDashboardData } from '../services/backgroundJobTelemetry.service';

const key = JOB_KEYS.NEWSLETTER_CADENCE;
const check = {
  id: 'not-due',
  jobKey: key,
  status: 'skipped',
  trigger: 'scheduler',
  startedAt: '2027-01-01T08:30:00Z',
  finishedAt: '2027-01-01T08:30:00Z',
  metrics: { skipped: true, reason: 'not-due' },
};
const lastBatch = {
  id: 'last-batch',
  jobKey: key,
  status: 'success',
  trigger: 'scheduler',
  startedAt: '2026-12-31T08:30:00Z',
  finishedAt: '2026-12-31T08:30:00Z',
  metrics: { skipped: false, total: 3, accepted: 0, failed: 3 },
};

async function receipt(rows) {
  const original = process.env.NEWSLETTER_CADENCE_ENABLED;
  process.env.NEWSLETTER_CADENCE_ENABLED = 'true';
  try {
    return await getDashboardData({
      now: new Date('2027-01-01T12:00:00Z'),
      historyLimit: 6,
      db: {
        read: async () => ({}),
        findWithOptions: async (collection, filter, options) =>
          collection === COLLECTION
            ? new Query(filter).find(rows).sort(options.sort).limit(options.limit).all()
            : [],
      },
      log: { warn: () => {} },
    });
  } finally {
    if (original === undefined) delete process.env.NEWSLETTER_CADENCE_ENABLED;
    else process.env.NEWSLETTER_CADENCE_ENABLED = original;
  }
}

for (const width of [320, 1440]) {
  test(`newsletter receipt distinguishes skipped check from last failed batch at ${width}px`, async ({
    page,
  }) => {
    const failed = await receipt([check, lastBatch]);
    const accepted = await receipt([
      check,
      { ...lastBatch, metrics: { total: 3, accepted: 3, failed: 0 } },
    ]);
    const unconfirmed = await receipt([
      check,
      { ...lastBatch, metrics: { total: 3, accepted: 3, failed: 0, unknown: {} } },
    ]);
    const root = path.join(__dirname, '../public');
    const html = fs
      .readFileSync(path.join(root, 'admin-debug.html'), 'utf8')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<link\b[^>]*>/gi, '');
    const writes = [];
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/*', route => {
      if (route.request().method() !== 'GET') writes.push(route.request().method());
      return new URL(route.request().url()).pathname === '/' && route.request().method() === 'GET'
        ? route.fulfill({ contentType: 'text/html', body: html })
        : route.abort();
    });
    await page.goto('http://jobs.test/');
    await page.evaluate(data => {
      window.fixtureData = data;
      window.AdminShared = {
        api: async (url, method) => {
          if (url !== '/api/admin/background-jobs?limit=6' || (method && method !== 'GET')) {
            throw new Error('Unexpected synthetic request');
          }
          return window.fixtureData;
        },
      };
      document.querySelector('#tab-background-jobs').hidden = false;
    }, failed);
    await page.addStyleTag({
      content: fs.readFileSync(
        path.join(root, 'assets/css/admin-debug-background-jobs.css'),
        'utf8'
      ),
    });
    await page.addScriptTag({
      content: fs.readFileSync(
        path.join(root, 'assets/js/pages/admin-debug-background-jobs.js'),
        'utf8'
      ),
    });
    await page.evaluate(() =>
      document.dispatchEvent(
        new CustomEvent('debug-tab-selected', { detail: { name: 'background-jobs' } })
      )
    );
    const card = page
      .locator('.bj-job-card')
      .filter({ has: page.getByRole('heading', { name: 'Automated newsletter cadence' }) });
    await expect(card.locator('.bj-health-pill')).toContainText('Failed');
    await expect(card.getByText('Last cadence check', { exact: true })).toBeVisible();
    await expect(card.locator('.bj-job-grid')).toContainText('No send due');
    await expect(card.locator('.bj-job-grid')).toContainText(
      'All recipients failed · 0/3 accepted, 3 failed'
    );
    await expect(card.getByText('Last success', { exact: true })).toHaveCount(0);
    await card.locator('summary').click();
    await expect(card.locator('.bj-history-table tbody tr').nth(0)).toContainText('No send due');
    await expect(card.locator('.bj-history-table tbody tr').nth(1)).toContainText(
      'All recipients failed'
    );
    await page.locator('[data-filter="attention"]').evaluate(el => el.click());
    await expect(card).toHaveCount(1);
    await expect(page.locator('.bj-stat--attention .bj-stat-value')).toHaveText(
      String(failed.summary.attention)
    );
    await page.evaluate(data => {
      window.fixtureData = data;
    }, accepted);
    await page.locator('#bj-refresh-btn').evaluate(el => el.click());
    await expect(card).toHaveCount(0);
    await page.locator('[data-filter="healthy"]').evaluate(el => el.click());
    await expect(card.locator('.bj-health-pill')).toContainText('Healthy');
    await expect(card.locator('.bj-job-grid')).toContainText(
      'All accepted by provider · 3/3 accepted, 0 failed'
    );
    await page.evaluate(data => {
      window.fixtureData = data;
    }, unconfirmed);
    await page.locator('#bj-refresh-btn').evaluate(el => el.click());
    await expect(card).toHaveCount(0);
    await page.locator('[data-filter="attention"]').evaluate(el => el.click());
    await expect(card.locator('.bj-health-pill')).toContainText('Warning');
    await expect(card.locator('.bj-job-grid')).toContainText('Batch outcome unconfirmed');
    await expect(card.locator('.bj-job-grid')).not.toContainText('All accepted by provider');
    await card.locator('summary').click();
    await expect(card.locator('.bj-history-table tbody tr').nth(1)).toContainText(
      'Batch outcome unconfirmed'
    );
    expect(writes).toEqual([]);
  });
}

/* global document:readonly, window:readonly */
import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  seedBackendFixtures,
  cleanupBackendFixtures,
  createRunId,
  loginAs,
} from './helpers/backend-fixtures.js';

test('@backend real detail pages use canonical routes and preserve synthetic customer navigation', async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const runId = createRunId('details');
  const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
  const exceptions = [];
  const delivered = new Set();
  const profileAssets = [
    'assets/js/pages/supplier-init.js',
    'assets/js/pages/supplier-profile-public-polish.js',
    'assets/js/supplier-profile-packages-v2.js',
    'assets/js/supplier-profile-polish.js',
    'assets/js/supplier-profile-polish-base.js',
    'assets/js/supplier-profile-theme-owner.js',
  ].map(asset => {
    const fingerprint = createHash('sha256')
      .update(readFileSync(`public/${asset}`))
      .digest('hex')
      .slice(0, 12);
    return `/${asset}?v=${fingerprint}`;
  });
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === new URL(baseURL).origin && response.ok()) {
      delivered.add(url.pathname + url.search);
    }
  });
  page.on('pageerror', error => exceptions.push(error.message));
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await loginAs(page, fixture.users.customer);
    for (const item of [fixture.supplier, fixture.package]) {
      const response = await page.goto(item.path, { waitUntil: 'load' });
      expect(response.status(), item.path).toBe(200);
      await expect(page.locator('main')).toBeVisible();
      await expect(page.locator('main')).toContainText(item.name || item.title);
      if (item === fixture.supplier) {
        const packageCards = page.locator('#supplier-package-cards-root[data-renderer="v2"]');
        const packageLink = packageCards
          .getByRole('link', { name: fixture.package.title, exact: true })
          .first();
        await expect(packageLink).toBeVisible();
        await expect(packageLink).toHaveAttribute('href', fixture.package.path);
        await expect.poll(() => profileAssets.filter(url => !delivered.has(url))).toEqual([]);
      }
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        new RegExp(`${item.path}$`)
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBeLessThanOrEqual(1);
      await testInfo.attach(item.name ? 'synthetic-trade-profile' : 'synthetic-package-detail', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
    await page.goto('/supplier/profile-customization');
    await expect(page).toHaveURL(new URL('/auth?reason=forbidden&required=supplier', baseURL).href);
    const restrictionNotice = page.locator('#auth-intent-notice');
    await expect(restrictionNotice).toBeVisible();
    await expect(restrictionNotice).toContainText('Access denied');
    await expect(restrictionNotice).toContainText('supplier account');
    await expect(page.locator('#login-status')).toContainText('Sign in with a different account');
    await expect(page.getByRole('heading', { name: 'Profile customisation' })).toHaveCount(0);
    await page.goto('/dashboard/customer');
    await expect(page).toHaveURL(/\/dashboard\/customer$/);
    await expect(page.locator('#welcome-heading')).toBeVisible();
    expect(exceptions).toEqual([]);
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});

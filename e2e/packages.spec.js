import { test, expect } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('Packages against the real backend @backend', () => {
  const runId = createRunId('packages');
  let fixtures;

  test.beforeAll(async ({ request }) => {
    fixtures = await seedBackendFixtures(request, runId);
  });

  test.afterAll(async ({ request }) => {
    await cleanupBackendFixtures(request, runId);
  });

  test('renders an approved package on its clean canonical URL', async ({ page }) => {
    await page.goto(fixtures.package.path);

    await expect(page.locator('#package-content')).toBeVisible();
    await expect(page.locator('#package-title')).toHaveText(fixtures.package.title);
    await expect(page.locator('#package-price')).toHaveText('£750');
    await expect(page.locator('#package-description')).toContainText(
      'full-day photography package'
    );
    await expect(page.locator('#pkg-sup-name')).toHaveText(fixtures.supplier.name);
    // The "View Profile" link now resolves straight to the clean canonical
    // supplier slug (see SEO-003 fix) rather than the legacy /supplier?id=
    // query form — Search Console had flagged /suppliers as still internally
    // linking to that query URL, competing with the slug for the same
    // content instead of consolidating into it.
    await expect(page.locator('#pkg-view-profile-btn')).toHaveAttribute(
      'href',
      fixtures.supplier.path
    );

    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(canonical).toBe(`https://event-flow.co.uk${fixtures.package.path}`);
  });

  test('redirects legacy query URLs to the clean package path in one hop', async ({ request }) => {
    for (const query of [
      `slug=${encodeURIComponent(fixtures.package.slug)}`,
      `id=${encodeURIComponent(fixtures.package.id)}`,
      `packageId=${encodeURIComponent(fixtures.package.id)}`,
    ]) {
      const response = await request.get(`/package?${query}`, {
        maxRedirects: 0,
      });
      expect(response.status()).toBe(301);
      expect(response.headers().location).toBe(fixtures.package.path);
    }
  });

  test('returns the current package, supplier and category contract from the API', async ({
    request,
  }) => {
    const response = await request.get(
      `/api/packages/${encodeURIComponent(fixtures.package.slug)}`
    );
    expect(response.ok()).toBe(true);
    const body = await response.json();

    expect(body.package).toMatchObject({
      id: fixtures.package.id,
      title: fixtures.package.title,
      approved: true,
      paused: false,
    });
    expect(body.supplier).toMatchObject({
      id: fixtures.supplier.id,
      name: fixtures.supplier.name,
    });
    expect(Array.isArray(body.categories)).toBe(true);
  });

  test('keeps paused packages out of indexable HTML while preserving the current API contract', async ({
    request,
  }) => {
    const htmlResponse = await request.get(
      `/package/${encodeURIComponent(fixtures.pausedPackage.slug)}`
    );
    expect(htmlResponse.status()).toBe(404);
    expect(htmlResponse.headers()['x-robots-tag']).toMatch(/noindex/);

    const apiResponse = await request.get(
      `/api/packages/${encodeURIComponent(fixtures.pausedPackage.slug)}`
    );
    expect(apiResponse.status()).toBe(404);
  });

  test('keeps unapproved and missing packages out of both public surfaces', async ({ request }) => {
    for (const slug of [fixtures.unapprovedPackage.slug, `missing-${runId}`]) {
      const htmlResponse = await request.get(`/package/${encodeURIComponent(slug)}`);
      expect(htmlResponse.status()).toBe(404);
      expect(htmlResponse.headers()['x-robots-tag']).toMatch(/noindex/);

      const apiResponse = await request.get(`/api/packages/${encodeURIComponent(slug)}`);
      expect(apiResponse.status()).toBe(404);
    }
  });

  test('carries a public service into the project form before guest sign-in', async ({
    page,
    context,
  }) => {
    await context.clearCookies();
    await page.goto(fixtures.package.path);
    await expect(page.locator('#pkg-add-to-plan-btn')).toBeVisible();
    await page.locator('#pkg-add-to-plan-btn').click();
    await page.waitForURL(/\/start\?/);

    const url = new URL(page.url());
    expect(url.searchParams.get('packageId')).toBe(fixtures.package.id);
    await expect(page.locator('#nt-project-service')).toBeVisible();
    await expect(page.locator('#nt-project-service-status')).toContainText(
      'not booked or paid for'
    );
  });
});

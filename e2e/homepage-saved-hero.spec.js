import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { buildHomepageManager } from '../utils/homepage-manager';
import { renderHomepagePresentation } from '../utils/homepage-presentation';

const image = '/uploads/homepage-collage/fixture.webp';
const slot = buildHomepageManager({
  homepageManager: {
    versions: {
      v1: {
        settings: {
          hiddenCategorySlugs: ['roofing'],
          mediaLibrary: {
            mode: 'uploads',
            selectedUploads: [{ id: 'qa', url: image, assignedTargets: ['hero'] }],
          },
        },
      },
    },
  },
}).versions.v1.settings;

for (const width of [320, 390, 768, 1440]) {
  test(`saved hero is visible, decoded and fits at ${width}px`, async ({ page, baseURL }) => {
    const root = path.join(__dirname, '../public');
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (url.pathname === '/fixture')
        return route.fulfill({
          contentType: 'text/html',
          body: renderHomepagePresentation(
            fs.readFileSync(path.join(root, 'index.html'), 'utf8'),
            slot
          ),
        });
      if (url.pathname === image)
        return route.fulfill({
          contentType: 'image/webp',
          body: fs.readFileSync(path.join(root, 'assets/nowtrades/plumbing.webp')),
        });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
      return route.continue();
    });
    await page.goto('/fixture', { waitUntil: 'domcontentloaded' });
    const hero = page.locator('.nt-hero-art img');
    await expect(hero).toHaveAttribute('src', image);
    await expect(hero).toBeVisible();
    await expect.poll(() => hero.evaluate(el => el.complete && el.naturalWidth > 0)).toBeTruthy();
    const box = await hero.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.width).toBeGreaterThan(100);
    expect(box.height).toBeGreaterThan(80);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    await expect(page.locator('.nt-category[data-photo="roofing"]')).toHaveCount(0);
    await expect(page.locator('.nt-category[data-photo="plumbing"]')).toHaveCount(1);
  });
}

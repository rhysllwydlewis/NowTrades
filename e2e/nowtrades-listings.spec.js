import { test, expect } from '@playwright/test';
import path from 'node:path';

test('saved items link to a specific listing and can be removed under strict script policy', async ({
  page,
}) => {
  const listing = { id: 'trade_1', title: 'Drill', price: 25, status: 'active', images: [] };
  let saved = true;
  let error = true;
  const writes = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const ok = json => route.fulfill({ json });
    if (path.endsWith('/auth/me')) {
      return ok({ user: { id: 'trader', role: 'supplier', name: 'Test Trader' } });
    }
    if (path.endsWith('/csrf-token')) {
      return ok({ csrfToken: 'synthetic-token' });
    }
    if (path.endsWith('/marketplace/my-listings')) {
      return ok({ listings: [listing] });
    }
    if (path.endsWith('/marketplace/saved')) {
      if (error) {
        return route.fulfill({ status: 503, json: {} });
      }
      return ok({ savedItems: saved ? [{ id: listing.id, listing }] : [] });
    }
    if (request.method() === 'DELETE' && path.endsWith('/marketplace/saved/trade_1')) {
      writes.push(request.headers()['x-csrf-token']);
      saved = false;
      return ok({ ok: true });
    }
    return ok({});
  });
  await page.route('**/my-marketplace-listings', async route => {

    await route.fulfill({
      path: path.resolve('public/my-marketplace-listings.html'),
      headers: { 'content-security-policy': "script-src 'self'" },
    });
  });
  await page.goto('/my-marketplace-listings');
  await page.getByRole('button', { name: 'Saved Items' }).click();
  await expect(page.getByText('Unable to load saved items right now.')).toBeVisible();
  error = false;
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.getByRole('button', { name: 'Try again' }).click(),
  ]);
  await page.getByRole('button', { name: 'Saved Items' }).click();
  await expect(page.getByRole('link', { name: 'View in Marketplace' })).toHaveAttribute(
    'href',
    '/marketplace?listing=trade_1'
  );
  await page.getByRole('button', { name: 'Remove Saved' }).click();
  await expect(page.getByText('No saved items yet')).toBeVisible();
  expect(writes).toEqual(['synthetic-token']);
});

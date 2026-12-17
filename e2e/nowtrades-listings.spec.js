import { test, expect } from '@playwright/test';
import path from 'node:path';

test('saved items link to a specific listing and can be removed under strict script policy', async ({
  page,
}) => {
  const listing = {
    id: 'trade_1',
    title: 'Drill',
    price: 25,
    status: 'active',
    approved: true,
    images: [],
  };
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

test('saved listing opens its seller; fallback composer retries failed sends without duplicates', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  const listing = {
    id: 'trade_1',
    title: "Builder's drill",
    price: 25,
    status: 'active',
    sellerUserId: 'seller',
    category: 'tools',
    images: [],
  };
  let creates = 0;
  const sends = [];
  const keys = [];
  const conversationId = '1234567890abcdef12345678';
  await page.route('**/messenger/js/QuickComposeV4.js*', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request();
    const endpoint = new URL(request.url()).pathname;
    const ok = json => route.fulfill({ json });
    if (endpoint.endsWith('/auth/me')) {
      return ok({ user: { id: 'buyer', role: 'customer', name: 'Test Buyer' } });
    }
    if (endpoint.endsWith('/csrf-token')) {
      return ok({ csrfToken: 'synthetic-token' });
    }
    if (endpoint.endsWith('/marketplace/listings')) {
      return ok({ listings: [listing] });
    }
    if (endpoint.endsWith('/marketplace/listings/trade_1')) {
      return ok({ listing });
    }
    if (endpoint.endsWith('/messenger/conversations') && request.method() === 'POST') {
      creates++;
      return ok({ conversation: { _id: conversationId } });
    }
    if (endpoint.endsWith(`/${conversationId}/messages`)) {
      sends.push(request.postDataJSON().content);
      keys.push(request.postDataJSON().clientMessageId);
      if (sends.length === 1) {
        return route.fulfill({ status: 503, json: { error: 'Please retry' } });
      }
      return ok({ success: true, message: { _id: 'message' } });
    }
    return ok({});
  });
  await page.route('**/messenger/?conversation=*', route =>
    route.fulfill({ body: '<h1>Conversation fixture</h1>', contentType: 'text/html' })
  );
  await page.goto('/marketplace?listing=trade_1', { waitUntil: 'domcontentloaded' });
  await page.locator('.listing-message-toggle').click();
  const input = page.locator('.listing-inline-composer-input');
  const send = page.locator('.listing-inline-composer-send');
  await input.fill('Is this available?');
  await send.click();
  await expect(page.locator('.listing-inline-composer-status')).toHaveText('Please retry');
  await expect(input).toHaveValue('Is this available?');
  await send.click();
  await expect(send).toHaveText('Go to Conversation');
  await send.click();
  await expect(page).toHaveURL(new RegExp(`/messenger/\\?conversation=${conversationId}$`));
  expect(creates).toBe(1);
  expect(keys[0]).toMatch(/^[a-z0-9-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  expect(sends).toEqual(['Is this available?', 'Is this available?']);
});

test('listing share reports clipboard success and fallback failure without a browser alert', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  const listing = {
    id: 'share-test',
    title: 'Test workbench',
    description: 'A synthetic listing',
    status: 'active',
    price: 25,
    images: [],
  };
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({
      json: pathname.endsWith('/marketplace/listings/' + listing.id)
        ? { listing }
        : pathname.endsWith('/marketplace/listings')
          ? { listings: [listing] }
          : {},
    });
  });
  await page.addInitScript(() => {
    let held = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async text => {
          if (held) throw new Error('Clipboard access unavailable');
          held = text;
          document.documentElement.dataset.testCopiedText = text;
        },
      },
    });
    document.execCommand = () => false;
  });
  const alerts = [];
  page.on('dialog', async dialog => {
    alerts.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goto('/marketplace?listing=' + listing.id);
  const copy = page.getByRole('button', { name: 'Copy Link' });
  const status = page.locator('[data-listing-share-status]');
  await copy.click();
  await expect(status).toHaveText('Link copied to clipboard!');
  await expect(page.locator('html')).toHaveAttribute(
    'data-test-copied-text',
    baseURL + '/marketplace?listing=' + listing.id
  );
  await copy.click();
  await expect(status).toHaveText('Failed to copy link');
  await expect(copy).toBeFocused();
  expect(alerts).toEqual([]);
});

test('floating seller compose reuses the same message key after a conversation conflict and send failure', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  const listing = {
    id: 'quick-listing',
    title: 'Workshop bench',
    description: 'Synthetic Marketplace listing',
    sellerUserId: 'quick-seller',
    price: 40,
    status: 'active',
    category: 'tools',
    images: [],
  };
  const conversationId = '1234567890abcdef12345678';
  const creates = [];
  const sends = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname;
    const ok = json => route.fulfill({ json });
    if (pathname.endsWith('/auth/me')) {
      return ok({ user: { id: 'quick-buyer', role: 'customer', name: 'Fixture buyer' } });
    }
    if (pathname.endsWith('/marketplace/listings/' + listing.id)) return ok({ listing });
    if (pathname.endsWith('/marketplace/listings')) return ok({ listings: [listing] });
    if (pathname.endsWith('/messenger/conversations') && req.method() === 'POST') {
      creates.push(req.postDataJSON());
      return route.fulfill({ status: 409, json: { conversationId } });
    }
    if (pathname.endsWith(`/${conversationId}/messages`)) {
      sends.push(req.postDataJSON());
      if (sends.length === 1) {
        return route.fulfill({ status: 503, json: { error: 'Fixture interrupted send' } });
      }
      return ok({ success: true, message: { _id: 'fixture-message' } });
    }
    return ok({});
  });
  await page.route('**/messenger/?conversation=*', route =>
    route.fulfill({ body: '<h1>Fixture conversation</h1>', contentType: 'text/html' })
  );
  await page.goto('/marketplace?listing=' + listing.id);
  await page.locator('.listing-message-toggle').click();
  const panel = page.getByRole('dialog', { name: 'New Message' });
  const input = panel.locator('#qcv4-message');
  const send = panel.getByRole('button', { name: 'Send Message' });
  await input.fill('Can I collect this on Saturday?');
  await send.click();
  await expect(panel.locator('#qcv4-error')).toContainText('Failed to send message.');
  await expect(input).toHaveValue('Can I collect this on Saturday?');
  await send.click();
  await expect(page).toHaveURL(new RegExp(`/messenger/\\?conversation=${conversationId}$`));
  expect(creates).toEqual(
    Array(2).fill({
      type: 'marketplace',
      participantIds: ['quick-seller'],
      context: {
        type: 'marketplace_listing',
        referenceId: listing.id,
        referenceTitle: listing.title,
      },
    })
  );
  expect(sends[0].clientMessageId).toMatch(/^[0-9a-f-]{36}$/);
  expect(sends).toEqual(
    Array(2).fill({
      content: 'Can I collect this on Saturday?',
      clientMessageId: sends[0].clientMessageId,
    })
  );
});

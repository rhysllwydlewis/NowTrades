import { test, expect } from '@playwright/test';

test('NowTrades retires public pages and direct template aliases without loading private data', async ({
  page,
}) => {
  const calls = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname.startsWith('/api/')) calls.push(req.url());
  });
  for (const path of [
    '/wedding',
    '/wedding.html',
    '/wedding/demo-couple',
    '/wedding/demo-couple?preview=1',
  ]) {
    const response = await page.goto(path);
    expect(response.status()).toBe(410);
    expect(response.headers()['x-robots-tag']).toContain('noindex');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('main')).toContainText('no longer available');
    await expect(page.locator('main')).not.toContainText(/Event[- ]?Flow|wedding/i);
    await expect(page.locator('form,script')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Find local tradespeople' })).toHaveAttribute(
      'href',
      '/suppliers'
    );
  }
  expect(calls).toEqual([]);
});

test('NowTrades customer dashboard source no longer advertises the retired widget', async () => {
  const html = require('node:fs').readFileSync('public/dashboard-customer.html', 'utf8');
  expect(html).not.toMatch(/ww-card-open-app-btn|customer-wedding-website.js/);
});

// Preserve renderer regressions as isolated component fixtures. These are NOT live routes.
test.describe('Archived renderer compatibility', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/__archive/demo-couple', route =>
      route.fulfill({ path: 'public/wedding.html', contentType: 'text/html' })
    );
  });
  test('public /wedding/:slug renders key sections', async ({ page }) => {
    await page.route('**/api/public/wedding-websites/**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          website: {
            coupleNames: 'Alex & Sam',
            welcomeMessage: 'Welcome to our day',
            venueName: 'Hilltop House',
            eventDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
            rsvpEnabled: true,
            status: 'published',
            mealOptions: ['Vegan'],
          },
        }),
      });
    });

    await page.goto('/__archive/demo-couple');
    await expect(page.locator('h1')).toContainText('Alex & Sam');
    await expect(page.locator('#rsvp')).toBeVisible();
    await expect(page.locator('#rsvp-form')).toBeVisible();
  });

  test('public page honours the palette, gallery and decline flow', async ({ page }) => {
    const rsvps = [];
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await page.route('**/api/public/wedding-websites/**', async route => {
      if (route.request().method() === 'POST') {
        rsvps.push(JSON.parse(route.request().postData()));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Thank you — your RSVP has been received.' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          website: {
            coupleNames: 'Alex & Sam',
            eventDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
            ceremonyVenueName: 'Hilltop House',
            ceremonyTime: '2:00pm',
            rsvpEnabled: true,
            accentColor: '#8D3F6F',
            heroLayout: 'editorial',
            coverImageUrl: png,
            galleryImages: [{ imageUrl: png, caption: 'Spring' }],
            weddingParty: [{ name: 'Jo Bloggs', role: 'Best man' }],
          },
        }),
      });
    });

    await page.goto('/__archive/demo-couple');
    await expect(page.locator('.wed-hero--editorial')).toBeVisible();
    await expect(page.locator('.wed-nav a[href="#gallery"]')).toHaveCount(1);
    await page.locator('.wed-gallery__item button').first().click();
    await expect(page.locator('.wed-lightbox figcaption')).toHaveText('Spring');
    await page.keyboard.press('Escape');

    await page.fill('[name="guestName"]', 'Pat Guest');
    await page.check('input[name="attending"][value="false"]');
    await expect(page.locator('[name="partySize"]')).toBeHidden();
    await page.click('#rsvp-form button[type="submit"]');
    await expect(page.locator('.wed-done')).toContainText('Thank you');
    expect(rsvps).toHaveLength(1);
    expect(rsvps[0]).toMatchObject({ guestName: 'Pat Guest', attending: 'false' });
    expect(rsvps[0].partySize).toBeUndefined();
  });

  test('password-protected public page asks for the password first', async ({ page }) => {
    let unlocked = false;
    await page.route('**/api/public/wedding-websites/**', async route => {
      const request = route.request();
      if (request.method() === 'POST' && request.url().endsWith('/access')) {
        unlocked = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{"success":true}',
        });
        return;
      }
      await route.fulfill({
        status: unlocked ? 200 : 401,
        contentType: 'application/json',
        body: JSON.stringify(
          unlocked
            ? { website: { coupleNames: 'Alex & Sam', rsvpEnabled: true } }
            : { error: 'Password required', passwordRequired: true }
        ),
      });
    });

    await page.goto('/__archive/demo-couple');
    await expect(page.locator('#wed-password-form')).toBeVisible();
    await page.fill('[name="password"]', 'secret');
    await page.click('#wed-password-form button');
    await expect(page.locator('h1')).toContainText('Alex & Sam');
  });

  test('customer dashboard quick-start renders module shell', async ({ page }) => {
    await page.addInitScript(() => {
      window.fetch = async url => {
        const path = String(url);
        if (path.includes('/api/me/plans/wedding-workspace')) {
          return new Response(
            JSON.stringify({ plan: { id: 'p1', eventType: 'wedding', name: 'Test wedding' } }),
            { status: 200 }
          );
        }
        if (path.includes('/api/me/plans/p1/wedding-website')) {
          return new Response(JSON.stringify({ website: null }), { status: 200 });
        }
        return new Response(JSON.stringify({ plans: [] }), { status: 200 });
      };
    });

    await page.route('**/__archive/dashboard', route =>
      route.fulfill({
        contentType: 'text/html',
        body: '<link rel="stylesheet" href="/assets/css/customer-wedding-website.css"><div id="wedding-website-dashboard-root"><button class="ww-card-open-app-btn">Open</button></div><script src="/assets/js/pages/customer-wedding-website.js"></script>',
      })
    );
    await page.goto('/__archive/dashboard');
    await page.evaluate(() => {
      window.initWeddingWebsiteDashboard([]);
    });
    await page.click('.ww-card-open-app-btn');
    await page.click('#ww-tab-website');
    await page
      .getByRole('button', { name: 'Create wedding website', exact: true })
      .click({ timeout: 7000 });
    await expect(page.locator('#ww-create')).toBeVisible();
  });
});

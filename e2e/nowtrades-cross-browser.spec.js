/* global document:readonly */
import { expect, test } from '@playwright/test';

test.describe('NowTrades cross-browser public journeys', () => {
  test.skip(process.env.E2E_MODE === 'full', 'Public fixture suite; no external traffic or writes');
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ context, baseURL }) => {
    const origin = new URL(baseURL).origin;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)) {
      throw new Error('Cross-browser fixtures must run against a loopback server');
    }
    await context.route(
      url => url.origin !== origin,
      route => route.abort()
    );
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
  });

  async function open(page, path) {
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(response?.status(), path).toBe(200);
    expect(response?.headers()['x-nowtrades-fixture-fallback'], path).toBeUndefined();
    await expect(page.locator('main').first()).toBeVisible();
  }

  test('primary layout remains within the viewport at every supported width', async ({ page }) => {
    test.setTimeout(60_000);
    const routes = ['/', '/auth', '/contact', '/faq', '/marketplace', '/public-calendar'];
    const widths = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920];
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    for (const path of routes) {
      await open(page, path);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(1);
      }
    }
    expect(pageErrors).toEqual([]);
  });

  test('FAQ search and topic filters can recover from an empty result and reach an answer link', async ({
    page,
  }) => {
    await open(page, '/faq');
    const search = page.getByLabel('Search questions');
    const topic = page.getByLabel('Topic');
    const noResults = page.getByText('No matching questions.', { exact: false });
    const question = page.locator('summary').filter({ hasText: 'Where can I get help?' });
    await search.fill('contact form');
    await expect(question).toBeVisible();
    await topic.selectOption('hiring');
    await expect(question).toBeHidden();
    await expect(noResults).toBeVisible();
    await topic.selectOption('account');
    await expect(noResults).toBeHidden();
    await question.click();
    await page.getByRole('link', { name: 'Contact support' }).click();
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
  });

  test('calendar combines event type, trade, location and date, then clears to all events', async ({
    page,
  }) => {
    const event = {
      id: 'qa-workshop',
      title: 'Synthetic workshop',
      category: 'Carpentry',
      eventType: 'Workshop',
      startDate: '2031-05-15T10:00:00.000Z',
      status: 'published',
    };
    await page.route('**/api/v1/public-calendar/events?*', route => {
      const params = new URL(route.request().url()).searchParams;
      const filtered = params.has('eventType');
      return route.fulfill({ json: { events: filtered ? [] : [event], total: filtered ? 0 : 1 } });
    });
    await open(page, '/public-calendar');
    const addEvent = page.locator('#pc-modal-overlay');
    await expect(addEvent).toBeAttached();
    await expect(addEvent).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Add Event', exact: true })).toHaveCount(0);
    const filters = page.getByRole('search', { name: 'Filter events', exact: true });
    const card = page.getByRole('heading', { name: event.title });
    await expect(card).toBeVisible();
    await filters.getByLabel('Event type', { exact: true }).selectOption('Trade Show');
    await filters.getByLabel('Trade', { exact: true }).selectOption('Plumbing');
    await filters.getByLabel('Location', { exact: true }).fill('Cardiff');
    await filters.getByLabel('From date', { exact: true }).fill('2031-05-01');
    const [filtered] = await Promise.all([
      page.waitForRequest('**/api/v1/public-calendar/events?*'),
      filters.getByRole('button', { name: 'Search', exact: true }).click(),
    ]);
    expect(Object.fromEntries(new URL(filtered.url()).searchParams)).toMatchObject({
      eventType: 'Trade Show',
      category: 'Plumbing',
      location: 'Cardiff',
      startDate: '2031-05-01',
    });
    await expect(page.getByText('No events found')).toBeVisible();
    await filters.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(card).toBeVisible();
    await expect(filters.getByLabel('Event type', { exact: true })).toHaveValue('');
    await expect(filters.getByLabel('Trade', { exact: true })).toHaveValue('');
    await expect(filters.getByLabel('Location', { exact: true })).toHaveValue('');
    await expect(filters.getByLabel('From date', { exact: true })).toHaveValue('');
  });
});

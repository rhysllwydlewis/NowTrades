import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import {
  cleanupBackendFixtures,
  createRunId,
  E2E_HEADERS,
  loginAs,
  postWithCsrf,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

const quoteNotes = 'Replace kitchen tap and isolate the supply.';
const followUp = 'Can you inspect the kitchen tap before quoting?';
const projectName = 'Kitchen tap replacement';

async function privatePage(page, baseURL, user, width = 390) {
  const origin = new URL(baseURL).origin;
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  await page.setViewportSize({ width, height: 844 });
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(12000);
  await loginAs(page, user);
}

function postedPath(page, expression) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'POST' && expression.test(new URL(response.url()).pathname),
    { timeout: 10000 }
  );
}

async function loadPlans(page) {
  const response = await page.request.get('/api/v1/me/plans', { timeout: 8000 });
  expect(response.status()).toBe(200);
  return (await response.json()).plans;
}

async function makePlan(page, name) {
  const response = await postWithCsrf(page, '/api/v1/me/plans', { name, eventType: 'Plumbing' });
  expect(response.ok()).toBe(true);
  return (await response.json()).plan.id;
}

async function requestTradeQuote(page, data) {
  // Only the directory preview ranking is controlled. The selected trade,
  // quote writes and both role sessions are real disposable database records.
  await page.route(/\/api\/v2\/search\/suppliers\?/, route =>
    route.fulfill({
      json: {
        data: {
          results: [
            {
              id: data.supplier.id,
              name: data.supplier.name,
              category: 'Plumbing',
              ownerUserId: data.users.supplier.id,
              publicProfilePath: data.supplier.path,
              approved: true,
            },
          ],
        },
      },
    })
  );
  await page.goto('/');
  await page
    .locator('#nt-featured article')
    .filter({ hasText: data.supplier.name })
    .getByRole('button', { name: 'Request a quote' })
    .click();
  await page.locator('#quote-name').fill('Synthetic Journey Customer');
  await page.locator('#quote-email').fill(data.users.customer.email);
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill(quoteNotes);
  const saved = postedPath(page, /^\/api\/v1\/quote-requests$/);
  await page.locator('#quote-submit-btn').click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const { data: accepted } = await response.json();
  expect(accepted.quoteRequestId).toBeTruthy();
  await page.getByRole('link', { name: 'View your quote requests' }).click();
  return accepted.quoteRequestId;
}

async function sendProfileMessage(page, supplierName) {
  await expect(
    page.getByRole('heading', { name: supplierName, exact: true }).first()
  ).toBeVisible();
  await page.locator('#btn-enquiry').click();
  const composer = page.getByRole('dialog', { name: 'New Message' });
  const send = composer.getByRole('button', { name: 'Send Message' });
  await composer.getByRole('textbox', { name: 'Message' }).fill('');
  await expect(send).toBeDisabled();
  await composer.getByRole('textbox', { name: 'Message' }).fill(followUp);
  const posted = postedPath(page, /^\/api\/v4\/messenger\/conversations\/[^/]+\/messages$/);
  await send.click();
  const response = await posted;
  expect(response.ok()).toBe(true);
  await expect(page).toHaveURL(/\/messenger\/\?conversation=/);
  const url = new URL(page.url());
  return {
    inbox: url.pathname + url.search,
    messageApi: new URL(response.url()).pathname,
  };
}

test.describe('Customer quote, project and planning handoffs @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Uses disposable customer and trade records');

  test('calendar stays usable across months when the external calendar cannot load', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('customer-calendar-month');
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer, 320);
      // Local noon keeps December 15 the same date in UK winter time.
      await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
      await page.goto('/dashboard/customer');
      const calendar = page.getByRole('region', { name: 'Calendar month', exact: true });
      const next = calendar.getByRole('button', { name: 'Next month' });
      const prev = calendar.getByRole('button', { name: 'Previous month' });
      const heading = calendar.getByRole('heading');
      await expect(heading).toHaveText('December 2026');
      const requestCounts = { reads: 0, writes: 0 };
      page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/me/calendar-entries') {
          requestCounts[req.method() === 'GET' ? 'reads' : 'writes']++;
        }
      });
      await next.focus();
      await page.keyboard.press('Enter');
      await expect(heading).toHaveText('January 2027');
      await expect(next).toBeFocused();
      await prev.click();
      await expect(heading).toHaveText('December 2026');
      await expect(prev).toBeFocused();
      await next.click();
      expect(requestCounts).toEqual({ reads: 0, writes: 0 });

      const day = calendar.getByRole('button', { name: 'Add calendar entry for 22 Jan 2027' });
      await day.click();
      const dialog = page.getByRole('dialog', { name: 'Add Calendar Entry' });
      await expect(dialog.locator('#cal-entry-date')).toHaveValue('2027-01-22');
      await dialog.locator('#cal-entry-title').fill('Boiler service');
      await dialog.locator('#cal-entry-type').selectOption('appointment');
      await dialog.getByRole('button', { name: 'Add Entry' }).click();
      await expect(dialog).not.toBeVisible();
      await expect(day).toContainText('Boiler service');
      await expect(heading).toHaveText('January 2027');
      expect(requestCounts.writes).toBe(1);

      const today = calendar.getByRole('button', { name: 'Today' });
      await today.click();
      await expect(heading).toHaveText('December 2026');
      await expect(today).toBeFocused();
      await expect(calendar.locator('.cal-fallback-day--today')).toHaveAttribute(
        'data-date',
        '2026-12-15'
      );
      await next.click();
      await expect(day).toContainText('Boiler service');
      const area = await calendar.boundingBox();
      for (const control of [prev, today, next]) {
        const rect = await control.boundingBox();
        expect(rect.width).toBeGreaterThanOrEqual(44);
        expect(rect.height).toBeGreaterThanOrEqual(44);
        expect(rect.x).toBeGreaterThanOrEqual(area.x);
        expect(rect.x + rect.width).toBeLessThanOrEqual(area.x + area.width + 1);
      }
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('mobile owned quote links to the same trade conversation and a project the customer can reopen', async ({
    page,
    browser,
    baseURL,
    request,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('customer-handoff');
    const tradeContext = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      await privatePage(page, baseURL, fixture.users.customer);
      const quoteId = await requestTradeQuote(page, fixture);
      await expect(page).toHaveURL(/\/dashboard\/customer/);
      const quoteHistory = page.locator('#customer-quotes');
      await expect(quoteHistory).toContainText(quoteNotes);
      await quoteHistory
        .getByRole('link', {
          name: `View ${fixture.supplier.name} and message`,
          exact: true,
        })
        .click();
      const thread = await sendProfileMessage(page, fixture.supplier.name);

      const recipient = await tradeContext.newPage();
      await privatePage(recipient, baseURL, fixture.users.supplier, 1440);
      const received = await recipient.request.get(thread.messageApi, { timeout: 8000 });
      expect(received.status()).toBe(200);
      const { messages } = await received.json();
      expect(messages.map(message => message.content)).toEqual([followUp]);
      await recipient.goto(thread.inbox);
      await expect(recipient.getByText(followUp, { exact: true })).toBeVisible();

      await page.goto('/dashboard/customer');
      await expect(quoteHistory).toContainText(quoteNotes);
      await quoteHistory.getByRole('link', { name: 'Plan this work', exact: true }).click();
      await expect(page).toHaveURL(/\/start\?quote=/);
      expect(new URL(page.url()).searchParams.get('quote')).toBe(quoteId);
      await expect(page.locator('#nt-location')).toHaveValue('Cardiff');
      await expect(page.locator('#nt-notes')).toHaveValue(quoteNotes);
      await page.locator('#nt-name').fill(projectName);
      const created = postedPath(page, /^\/api\/v1\/me\/plans$/);
      await page.getByRole('button', { name: 'Save project' }).click();
      expect((await created).ok()).toBe(true);
      await expect(page).toHaveURL(/\/dashboard\/customer/);
      const plans = await loadPlans(page);
      expect(plans.filter(plan => plan.name === projectName)).toHaveLength(1);
      const saved = plans.find(plan => plan.name === projectName);
      expect(saved).toMatchObject({ name: projectName, location: 'Cardiff', notes: quoteNotes });

      await page.reload();
      await page.getByRole('button', { name: `Edit ${projectName}`, exact: true }).click();
      const edit = page.getByRole('dialog');
      await expect(edit).toBeVisible();
      await expect(edit.getByRole('textbox', { name: /^(Plan|Project) name$/i })).toHaveValue(
        projectName
      );
      await expect(edit.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(
        quoteNotes
      );
    } finally {
      try {
        await tradeContext.close();
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    }
  });

  test('public trade profile does not claim an unproven response time even without polish', async ({
    page,
    baseURL,
    request,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('profile-response-truth');
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      await privatePage(page, baseURL, fixture.users.customer, 1440);
      let legacyResponse = null;
      await page.route(
        url => url.pathname === `/api/suppliers/${fixture.supplier.id}`,
        async route => {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          const profile = await response.json();
          await route.fulfill({
            status: response.status(),
            json: {
              ...profile,
              avgResponseTime: legacyResponse,
              location: 'Cardiff',
              priceRange: '£100–£300',
            },
          });
        }
      );

      const noClaim = async polished => {
        const card = page.locator('.sp-cta-card');
        await expect(page.locator('#btn-enquiry')).toBeEnabled();
        await expect(card.getByRole('button', { name: /message/i })).toBeVisible();
        if (polished) {
          await expect(page.locator('html')).toHaveAttribute('data-sp-theme-ready', 'true');
          await expect(card.locator('.sp-contact-summary')).toContainText('Cardiff');
          await expect(card.locator('.sp-contact-summary')).toContainText('£100–£300');
        } else {
          await expect(page.locator('html')).not.toHaveAttribute('data-sp-theme-ready', 'true');
          await expect(page.locator('#sp-sidebar-details')).toContainText('Cardiff');
          await expect(page.locator('#sp-sidebar-details')).toContainText('£100–£300');
        }
        await expect(card.getByText('Response', { exact: true })).toHaveCount(0);
        await expect(card.locator('.sp-cta-card__note')).toHaveCount(0);
        await expect(
          page.locator('.sp-detail-row__label').filter({ hasText: /^Response$/ })
        ).toHaveCount(0);
        await expect(page.locator('.sp-stat__label').filter({ hasText: /^Response$/ })).toHaveCount(
          0
        );
        await expect(card).not.toContainText(
          /responds within|typically responds|send a message to the business through/i
        );
      };
      await page.goto(fixture.supplier.path);
      await noClaim(true);
      legacyResponse = 6;
      await page.reload();
      await noClaim(true);

      // The base renderer must be truthful even if both cosmetic scripts fail.
      await page.route('**/assets/js/supplier-profile-packages-v2.js*', route => route.abort());
      await page.route('**/assets/js/pages/supplier-profile-public-polish.js*', route =>
        route.abort()
      );
      await page.reload();
      await noClaim(false);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('profile favourite persists, reopens from saved trades, removes and refuses failed writes', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('profile-favourite');
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      await privatePage(page, baseURL, fixture.users.customer, 320);
      await page.goto(fixture.supplier.path);
      await expect(
        page.getByRole('heading', { name: fixture.supplier.name, exact: true }).first()
      ).toBeVisible();
      const save = page.locator('#btn-save');
      await expect(save).toBeEnabled();
      const added = postedPath(page, /\/api\/(v1\/)?shortlist$/);
      await save.click();
      const response = await added;
      expect(response.ok()).toBe(true);
      await expect(save).toHaveAttribute('aria-pressed', 'true');
      const saved = await (await page.request.get('/api/v1/shortlist')).json();
      expect(saved.data.items).toContainEqual(
        expect.objectContaining({ id: fixture.supplier.id, href: fixture.supplier.path })
      );

      await page.goto('/dashboard/customer');
      const link = page
        .locator('#saved-suppliers-status')
        .getByRole('link', { name: fixture.supplier.name });
      await expect(link).toHaveAttribute('href', fixture.supplier.path);
      await link.click();
      await expect(page).toHaveURL(url => url.pathname === fixture.supplier.path);
      await expect(save).toHaveAttribute('aria-pressed', 'true');
      await page.setViewportSize({ width: 768, height: 844 });

      const removed = page.waitForResponse(
        res =>
          res.request().method() === 'DELETE' &&
          new URL(res.url()).pathname.endsWith('/shortlist/supplier/' + fixture.supplier.id)
      );
      await save.click();
      expect((await removed).ok()).toBe(true);
      await expect(save).toHaveAttribute('aria-pressed', 'false');
      expect((await (await page.request.get('/api/v1/shortlist')).json()).data.items).toEqual([]);

      await page.route('**/api/v1/shortlist', route =>
        route.request().method() === 'POST'
          ? route.fulfill({ status: 200, json: {} })
          : route.continue()
      );
      await save.click();
      await expect(
        page.getByText('Could not update your shortlist. Please try again.').first()
      ).toBeVisible();
      await expect(save).toHaveAttribute('aria-pressed', 'false');
      expect((await (await page.request.get('/api/v1/shortlist')).json()).data.items).toEqual([]);

      // Another tab can save the same item while this one still says Save.
      // Pressing Save must never reverse the action into a removal.
      await page.unroute('**/api/v1/shortlist');
      expect(
        (
          await postWithCsrf(page, '/api/v1/shortlist', {
            type: 'supplier',
            id: fixture.supplier.id,
            name: fixture.supplier.name,
            href: fixture.supplier.path,
          })
        ).ok()
      ).toBe(true);
      await save.click();
      await expect(save).toHaveAttribute('aria-pressed', 'true');
      expect((await (await page.request.get('/api/v1/shortlist')).json()).data.items).toHaveLength(
        1
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        768
      );
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('profile favourite never saves against a different account after the profile was opened', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('profile-favourite-stale');
    const otherId = createRunId('profile-favourite-next');
    try {
      const first = await seedBackendFixtures(request, runId, { supplierTrade: true });
      const second = await seedBackendFixtures(request, otherId);
      await privatePage(page, baseURL, first.users.customer, 320);
      await page.goto(first.supplier.path);
      const save = page.locator('#btn-save');
      await expect(
        page.getByRole('heading', { name: first.supplier.name, exact: true }).first()
      ).toBeVisible();
      await expect(save).toBeEnabled();
      await loginAs(page, second.users.customer);
      await save.click();
      await expect(save).toBeEnabled();
      await expect(
        page.getByText('Your account changed. Reload this profile and try again.').first()
      ).toBeVisible();
      expect((await (await page.request.get('/api/v1/shortlist')).json()).data.items).toEqual([]);
      await expect(save).not.toHaveAttribute('aria-pressed', 'true');

      // Switch after a fresh account read and a successful shortlist read,
      // before the write. The server must still reject the expected account.
      await loginAs(page, first.users.customer);
      await page.reload();
      await expect(save).toBeEnabled();
      let switched = false;
      await page.route('**/api/v1/shortlist', async route => {
        if (route.request().method() === 'GET' && !switched) {
          const oldList = await route.fetch();
          expect(oldList.ok()).toBe(true);
          await loginAs(page, second.users.customer);
          switched = true;
          return route.fulfill({ response: oldList });
        }
        return route.continue();
      });
      const refused = postedPath(page, /\/api\/v1\/shortlist$/);
      await save.click();
      expect((await refused).status()).toBe(409);
      await expect(
        page.getByText('Your account changed. Reload this profile and try again.').first()
      ).toBeVisible();
      expect((await (await page.request.get('/api/v1/shortlist')).json()).data.items).toEqual([]);
      await expect(save).not.toHaveAttribute('aria-pressed', 'true');
    } finally {
      await cleanupBackendFixtures(request, otherId);
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('profile Message distinguishes a signed-out visitor from a temporary session failure', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('profile-message-session');
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      const origin = new URL(baseURL).origin;
      await page
        .context()
        .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
      await page.route(
        url => url.origin !== origin,
        route => route.abort()
      );
      await page.goto(fixture.supplier.path);
      const message = page.locator('#btn-enquiry');
      await expect(
        page.getByRole('heading', { name: fixture.supplier.name, exact: true }).first()
      ).toBeVisible();
      await page.route('**/api/v1/auth/me', route =>
        route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } })
      );
      await message.click();
      await expect(
        page.getByText('Could not open messages. Please try again.').first()
      ).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'New Message' })).not.toBeVisible();
      await page.unroute('**/api/v1/auth/me');
      await page.route('**/api/v1/auth/me', route => route.fulfill({ json: {} }));
      await message.click();
      await expect(
        page.getByText('Could not open messages. Please try again.').first()
      ).toBeVisible();
      await expect(page).toHaveURL(url => url.pathname === fixture.supplier.path);
      await expect(page.getByRole('dialog', { name: 'New Message' })).not.toBeVisible();
      await page.unroute('**/api/v1/auth/me');
      await message.click();
      await expect(page).toHaveURL(
        url =>
          url.pathname === '/auth' &&
          url.searchParams.get('redirect') === fixture.supplier.path &&
          url.searchParams.get('intent') === 'message'
      );
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/me'),
        page.goto(fixture.supplier.path),
      ]);
      await expect(page.locator('#btn-enquiry')).toBeEnabled();
      await expect(page).toHaveURL(url => url.pathname === fixture.supplier.path);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('profile messaging fallback treats malformed session success as unavailable', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('profile-message-fallback');
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      await privatePage(page, baseURL, fixture.users.customer);
      // Exercise the actual fallback when the local compose script could not load.
      await page.route('**/messenger/js/QuickComposeV4.js*', route => route.abort());
      await page.goto(fixture.supplier.path);
      const message = page.locator('#btn-enquiry');
      await expect(message).toBeEnabled();
      expect(await page.evaluate(() => typeof window.QuickComposeV4)).toBe('undefined');
      await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: {} } }));
      await message.click();
      await expect(
        page
          .getByRole('alert')
          .filter({ hasText: 'Could not open messages. Please try again.' })
          .first()
      ).toBeVisible();
      await expect(page).toHaveURL(url => url.pathname === fixture.supplier.path);
      await page.unroute('**/api/v1/auth/me');
      await message.click();
      await expect(page).toHaveURL(
        url =>
          url.pathname === '/messenger/' &&
          url.searchParams.get('recipientId') === fixture.users.supplier.id
      );
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('rapid repeated Message clicks and close-reopen do not discard a live draft', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('message-open-race');
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      await privatePage(page, baseURL, fixture.users.customer);
      await page.goto(fixture.supplier.path);
      const message = page.locator('#btn-enquiry');
      await expect(message).toBeEnabled();
      // Hold ONLY the compose component's fresh account fetch, not unrelated background
      // auth/notification requests. Each release performs the original real network request.
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        const pending = [];
        window.releaseComposeAuth = pending;
        window.restoreComposeAuth = () => {
          window.fetch = original;
        };
        window.fetch = (url, opts) =>
          url === '/api/v1/auth/me' &&
          opts?.cache === 'no-store' &&
          opts?.headers?.Accept === 'application/json'
            ? new Promise(resolve => pending.push(() => resolve(original(url, opts))))
            : original(url, opts);
      });
      await message.click();
      await expect.poll(() => page.evaluate(() => window.releaseComposeAuth.length)).toBe(1);
      await message.click();
      await page.evaluate(() => window.releaseComposeAuth[0]());
      const composer = page.getByRole('dialog', { name: 'New Message' });
      const textbox = composer.getByRole('textbox', { name: 'Message' });
      await expect(composer).toHaveClass(/qcv4-panel--visible/);
      await textbox.fill('Draft written while resolving duplicate click');
      await page.evaluate(() => window.releaseComposeAuth.slice(1).forEach(release => release()));
      await page.waitForTimeout(350);
      await expect(textbox).toHaveValue('Draft written while resolving duplicate click');
      await page.evaluate(() => window.restoreComposeAuth());

      // Focus returns to the opener on close. An immediate keyboard re-open must not
      // be erased by the cleanup timer belonging to the previously closed panel.
      await composer.getByRole('button', { name: 'Close compose panel' }).click();
      await page.keyboard.press('Enter');
      await expect(composer).toHaveClass(/qcv4-panel--visible/);
      await textbox.fill('Freshly opened draft');
      await page.waitForTimeout(350);
      await expect(textbox).toHaveValue('Freshly opened draft');

      let releaseCreation = null;
      const messageWrites = [];
      page.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/messages')) {
          messageWrites.push(req);
        }
      });
      await page.route('**/api/v4/messenger/conversations', async route => {
        if (route.request().method() !== 'POST') {
          return route.continue();
        }
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await new Promise(resolve => {
          releaseCreation = resolve;
        });
        await route.fulfill({ response });
      });
      await composer.getByRole('button', { name: 'Send Message' }).click();
      await expect.poll(() => Boolean(releaseCreation)).toBe(true);
      await composer.getByRole('button', { name: 'Close compose panel' }).click();
      await page.keyboard.press('Enter');
      await expect(composer).toHaveClass(/qcv4-panel--visible/);
      await textbox.fill('New draft after closing the pending send');
      releaseCreation();
      await page.waitForTimeout(350);
      await expect(textbox).toHaveValue('New draft after closing the pending send');
      expect(messageWrites).toHaveLength(0);
      await expect(page).toHaveURL(url => url.pathname === fixture.supplier.path);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('Message opened under one account never writes after switching accounts', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('composer-account-switch');
    const nextId = createRunId('composer-next-account');
    try {
      const first = await seedBackendFixtures(request, runId, { supplierTrade: true });
      const second = await seedBackendFixtures(request, nextId);
      await privatePage(page, baseURL, first.users.customer);
      await page.goto(first.supplier.path);
      await page.locator('#btn-enquiry').click();
      const composer = page.getByRole('dialog', { name: 'New Message' });
      const textbox = composer.getByRole('textbox', { name: 'Message' });
      await textbox.fill('Synthetic first account note');
      const writes = [];
      page.on('request', req => {
        if (
          req.method() === 'POST' &&
          new URL(req.url()).pathname.startsWith('/api/v4/messenger/conversations')
        )
          writes.push(req);
      });
      await loginAs(page, second.users.customer);
      await composer.getByRole('button', { name: 'Send Message' }).click();
      await expect(composer.getByRole('alert')).toHaveText(
        'Your account has changed. Close this message and start again.'
      );
      expect(writes).toHaveLength(0);
      await expect(textbox).toHaveValue('');
      // The service also checks the binding on BOTH writes when a session changes mid-submit.
      for (const path of [
        '/api/v4/messenger/conversations',
        '/api/v4/messenger/conversations/000000000000000000000000/messages',
      ]) {
        const response = await page.request.post(path, {
          headers: {
            ...E2E_HEADERS,
            'x-csrf-token': 'backend-e2e-csrf-token',
            'X-Compose-Account': first.users.customer.id,
          },
          data: {},
        });
        expect(response.status()).toBe(409);
        expect((await response.json()).code).toBe('COMPOSE_ACCOUNT_CHANGED');
      }
    } finally {
      await cleanupBackendFixtures(request, nextId);
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('Message clears the draft when the server detects an account switch during conversation creation', async ({
    page,
    baseURL,
    request,
  }) => {
    const runId = createRunId('composer-create-race');
    const nextId = createRunId('composer-create-next');
    try {
      const first = await seedBackendFixtures(request, runId, { supplierTrade: true });
      const second = await seedBackendFixtures(request, nextId);
      await privatePage(page, baseURL, first.users.customer);
      await page.goto(first.supplier.path);
      await page.locator('#btn-enquiry').click();
      const composer = page.getByRole('dialog', { name: 'New Message' });
      const textbox = composer.getByRole('textbox', { name: 'Message' });
      await textbox.fill('Synthetic draft for original account');
      const api = '/api/v4/messenger/conversations';
      const createPath = url => url.pathname === api;
      const messageWrites = [];
      let originalPayload = null;
      page.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/messages')) {
          messageWrites.push(req);
        }
      });
      await page.route(createPath, async route => {
        if (route.request().method() !== 'POST') {
          return route.continue();
        }
        // The component passed its fresh account precheck. Hold this fetch while the other
        // account signs in, then deliver a real response for the same body and stale binding.
        const account = route.request().headers()['x-compose-account'];
        expect(account).toBe(first.users.customer.id);
        originalPayload = route.request().postDataJSON();
        await loginAs(page, second.users.customer);
        const response = await page.request.post(api, {
          headers: {
            ...E2E_HEADERS,
            'X-CSRF-Token': 'backend-e2e-csrf-token',
            'X-Compose-Account': account,
          },
          data: originalPayload,
        });
        expect(response.status()).toBe(409);
        expect((await response.json()).code).toBe('COMPOSE_ACCOUNT_CHANGED');
        await route.fulfill({ response });
      });
      await composer.getByRole('button', { name: 'Send Message' }).click();
      await expect(composer.getByRole('alert')).toHaveText(
        'Your account has changed. Close this message and start again.'
      );
      await expect(textbox).toHaveValue('');
      await expect(textbox).toBeDisabled();
      await expect(composer.getByRole('button', { name: 'Send Message' })).toBeDisabled();
      expect(messageWrites).toHaveLength(0);

      // A genuine existing conversation still works, including the legacy 409 response
      // carrying its ID. Create a real thread, then exercise the browser's compatibility path.
      await page.unroute(createPath);
      await loginAs(page, first.users.customer);
      expect(originalPayload).toBeTruthy();
      const existing = await postWithCsrf(page, api, originalPayload);
      expect(existing.ok()).toBe(true);
      const { conversation } = await existing.json();
      const conversationId = conversation._id || conversation.id;
      await page.goto(first.supplier.path);
      await page.locator('#btn-enquiry').click();
      await expect(textbox).not.toHaveValue('Synthetic draft for original account');
      await textbox.fill('Allowed new message');
      await page.route(createPath, async route => {
        if (route.request().method() !== 'POST') {
          return route.continue();
        }
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        const { conversation: duplicate } = await response.json();
        expect(duplicate._id || duplicate.id).toBe(conversationId);
        await route.fulfill({ status: 409, json: { conversationId } });
      });
      const sent = postedPath(page, /^\/api\/v4\/messenger\/conversations\/[^/]+\/messages$/);
      await composer.getByRole('button', { name: 'Send Message' }).click();
      expect((await sent).ok()).toBe(true);
      await expect(page).toHaveURL(url => url.searchParams.get('conversation') === conversationId);
      const loaded = await page.request.get(
        `${api}/${encodeURIComponent(conversationId)}/messages`
      );
      expect(loaded.ok()).toBe(true);
      expect((await loaded.json()).messages.map(message => message.content)).toEqual([
        'Allowed new message',
      ]);
    } finally {
      await cleanupBackendFixtures(request, nextId);
      await cleanupBackendFixtures(request, runId);
    }
  });

  for (const current of [false, true]) {
    test(`device budget import survives a lost receipt (${current ? 'current' : 'legacy'} format)`, async ({
      page,
      baseURL,
      request,
    }) => {
      test.setTimeout(60000);
      const runId = createRunId('budget-import');
      try {
        const fixture = await seedBackendFixtures(request, runId);
        await privatePage(page, baseURL, fixture.users.customer);
        const id = await makePlan(page, 'Import into this project');
        const other = await makePlan(page, 'Do not change this project');
        if (current) {
          expect(
            (
              await postWithCsrf(page, '/api/me/plans/' + id + '/budget', {
                budgetItems: [
                  { id: 'tap', item: 'Existing project item', category: 'Plumbing', estimated: 9 },
                ],
              })
            ).ok()
          ).toBe(true);
          expect(
            (
              await page.request.patch('/api/me/plans/' + id, {
                headers: { ...E2E_HEADERS, 'x-csrf-token': 'backend-e2e-csrf-token' },
                data: { budget: '2500' },
              })
            ).ok()
          ).toBe(true);
        }
        const path = '/budget?plan=' + encodeURIComponent(id);
        await page.goto(path);
        await expect(page.locator('#bp-loaded')).toContainText('loaded');
        await page.evaluate(isCurrent => {
          const expense = { id: 'tap', name: 'Tap replacement', amount: 120 };
          localStorage.setItem('ef_budget', JSON.stringify({ total: 900, expenses: [expense] }));
          if (isCurrent)
            localStorage.setItem(
              'ef_budget_v2',
              JSON.stringify({
                total: 1000,
                items: [
                  {
                    id: 'tap',
                    item: 'Updated tap replacement',
                    estimated: 130,
                    actual: 120,
                    paid: 30,
                  },
                ],
              })
            );
        }, current);
        await page.reload();
        let dropped = false;
        let payload;
        await page.route('**/api/me/plans/' + id + '/budget*', async route => {
          if (dropped || route.request().method() !== 'POST') return route.continue();
          payload = route.request().postDataJSON();
          const committed = await route.fetch();
          expect(committed.ok()).toBe(true);
          dropped = true;
          return route.fulfill({ status: 503, json: { error: 'Synthetic lost receipt' } });
        });
        const move = page.getByRole('button', { name: 'Move to this plan' });
        await move.click();
        await expect.poll(() => dropped).toBe(true);
        // A second tab changes device data while the response for the original
        // import was lost. Retrying cannot append either the old or new rows.
        if (current) {
          const second = await page.context().newPage();
          await second.goto(path);
          const original = await second.evaluate(() => localStorage.getItem('ef_budget_v2'));
          await second.evaluate(() => {
            const draft = JSON.parse(localStorage.getItem('ef_budget_v2'));
            draft.items.push({ ...draft.items[0], id: 'second', item: 'Later device edit' });
            localStorage.setItem('ef_budget_v2', JSON.stringify(draft));
          });
          await second.reload();
          const changed = second.waitForResponse(
            r => r.url().endsWith('/budget-import') && r.request().method() === 'POST'
          );
          await second.getByRole('button', { name: 'Move to this plan' }).click();
          expect((await changed).status()).toBe(409);
          expect(await second.evaluate(() => localStorage.getItem('ef_budget_v2'))).toContain(
            'Later device edit'
          );
          expect((await loadPlans(page)).find(plan => plan.id === id).budgetItems).toHaveLength(2);
          await second.goto('/budget?plan=' + encodeURIComponent(other));
          await expect(second.locator('#bp-loaded')).toContainText('loaded');
          await expect(second.getByRole('button', { name: 'Move to this plan' })).toHaveCount(0);
          // Restore the fixture's original snapshot and replay its lost acknowledgement.
          await second.evaluate(data => localStorage.setItem('ef_budget_v2', data), original);
          await second.close();
        }
        await page.reload();
        await move.click();
        await expect(move).toHaveCount(0);
        const submit = (planId, account, data) =>
          page.request.post('/api/me/plans/' + planId + '/budget-import', {
            headers: {
              ...E2E_HEADERS,
              'X-Project-Account': account,
              'x-csrf-token': 'backend-e2e-csrf-token',
            },
            data,
          });
        const account = fixture.users.customer.id;
        expect((await submit(other, account, payload)).status()).toBe(409);
        expect((await submit(id, account + '-stale', payload)).status()).toBe(409);
        const parallel = await Promise.all([
          submit(id, account, payload),
          submit(id, account, payload),
        ]);
        expect(parallel.map(r => r.status())).toEqual([200, 200]);
        const plans = await loadPlans(page);
        const saved = plans.find(plan => plan.id === id);
        expect(saved.budgetItems).toHaveLength(current ? 2 : 1);
        if (current)
          expect(saved.budgetItems[0]).toMatchObject({
            id: 'tap',
            item: 'Existing project item',
            estimated: 9,
          });
        expect(saved.budgetItems.at(-1).item).toBe(
          current ? 'Updated tap replacement' : 'Tap replacement'
        );
        expect(Number(saved.budget)).toBe(current ? 2500 : 900);
        expect(plans.find(plan => plan.id === other).budgetItems || []).toHaveLength(0);
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    });
  }

  test('device budget can retarget a confirmed full-project rejection without losing its retry identity', async ({
    page,
    baseURL,
    request,
  }) => {
    test.setTimeout(60000);
    const runId = createRunId('device-full-project');
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const full = await makePlan(page, 'Full');
      const available = await makePlan(page, 'Available');
      const items = Array.from({ length: 500 }, (_, i) => ({
        id: 'item-' + i,
        item: 'Existing ' + i,
        estimated: 1,
      }));
      expect(
        (await postWithCsrf(page, '/api/me/plans/' + full + '/budget', { budgetItems: items })).ok()
      ).toBe(true);
      const local = {
        total: 300,
        items: [
          {
            id: 'pipe',
            item: 'Pipe length > 5 metres',
            category: '<b>Pipework</b>',
            notes: 'Price < 100',
            estimated: 200,
          },
        ],
      };
      await page.goto('/budget?plan=' + full);
      await expect(page.locator('#bp-loaded')).toContainText('loaded');
      await page.evaluate(
        value => localStorage.setItem('ef_budget_v2', JSON.stringify(value)),
        local
      );
      const route = '/budget?plan=';
      const move = page.getByRole('button', { name: 'Move to this plan' });
      await page.goto(route + full);
      const refused = postedPath(page, /\/budget-import$/);
      await move.click();
      const rejection = await refused;
      expect(rejection.status()).toBe(400);
      expect((await rejection.json()).code).toBe('DEVICE_BUDGET_CAPACITY');
      const originalKey = rejection.request().postDataJSON().requestId;
      await expect
        .poll(() =>
          page.evaluate(() => JSON.parse(localStorage.getItem('ef_budget_imported')).status)
        )
        .toBe('available');
      await page.goto(route + available);
      const completed = postedPath(page, /\/budget-import$/);
      await move.click();
      const moved = await completed;
      expect(moved.status()).toBe(200);
      expect(moved.request().postDataJSON().requestId).toBe(originalKey);
      const plan = (await loadPlans(page)).find(row => row.id === available);
      expect(plan.budgetItems).toHaveLength(1);
      expect(plan.budgetItems[0]).toMatchObject({
        item: 'Pipe length > 5 metres',
        category: 'Pipework',
        notes: 'Price < 100',
        estimated: 200,
      });
      await page.reload();
      await expect(page.locator('#bp-items')).toContainText('Pipe length > 5 metres');
      await expect(page.locator('#bp-items')).toContainText('Price < 100');
      await expect(page.locator('#bp-items .bp-cell-cat > b')).toHaveCount(0);
      expect(JSON.parse(await page.evaluate(() => localStorage.getItem('ef_budget_v2')))).toEqual(
        local
      );
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('budget saves numeric comparisons as plain text in the rendered page and downloaded reports', async ({
    page,
    baseURL,
    request,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('budget-comparison-text');
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const project = await makePlan(page, 'Pipework inspection');
      const budgetPath = `/budget?plan=${encodeURIComponent(project)}`;
      await page.goto(budgetPath);
      await page.getByRole('button', { name: 'Add your first item' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add item' });
      await dialog
        .getByRole('textbox', { name: 'Item', exact: true })
        .fill('Pipe length > 5 metres');
      await dialog.locator('#bp-f-estimated').fill('100');
      await dialog.locator('#bp-f-notes').fill('Price < 100');
      await dialog.getByRole('button', { name: 'Save item' }).click();
      await expect(dialog).not.toBeVisible();
      const plan = (await loadPlans(page)).find(row => row.id === project);
      expect(plan.budgetItems[0]).toMatchObject({
        item: 'Pipe length > 5 metres',
        notes: 'Price < 100',
      });

      const saved = await postWithCsrf(
        page,
        `/api/me/plans/${encodeURIComponent(project)}/budget`,
        {
          baseVersion: plan.budgetUpdatedAt,
          budgetItems: [
            ...plan.budgetItems,
            {
              id: 'markup',
              item: '<b>Valve</b>',
              category: '<i>Plumbing</i>',
              notes: '<img src="x" onerror="window.budgetMarkupMarker=true">Safe inspection note',
              estimated: 1,
            },
          ],
        }
      );
      expect(saved.ok()).toBe(true);
      const result = await saved.json();
      expect(result.budgetItems[1]).toMatchObject({
        item: 'Valve',
        category: 'Plumbing',
        notes: 'Safe inspection note',
      });
      await page.reload();
      const items = page.locator('#bp-items');
      await expect(items).toContainText('Pipe length > 5 metres');
      await expect(items).toContainText('Price < 100');
      await expect(items).toContainText('Safe inspection note');
      await expect(items.locator('b, i, img, script')).toHaveCount(0);
      expect(await page.evaluate(() => window.budgetMarkupMarker)).toBeUndefined();

      // Validate the actual files produced by the UI rather than mocking the report.
      const download = async name => {
        await page.locator('#bp-export-menu summary').click();
        const [file] = await Promise.all([
          page.waitForEvent('download'),
          page.getByRole('button', { name }).click(),
        ]);
        return readFile(await file.path());
      };
      const csv = (await download('Download CSV')).toString('utf8');
      expect(csv).toContain('Pipe length > 5 metres');
      expect(csv).toContain('Price < 100');
      expect(csv).toContain('Safe inspection note');
      expect(csv).not.toContain('<img');
      const pdf = (await download('Download PDF')).toString('latin1');
      expect(pdf).toContain('Pipe length > 5 metres');
      expect(pdf).toContain('Price < 100');
      expect(pdf).toContain('Safe inspection note');
      expect(pdf).toContain('Valve');
      expect(pdf).not.toContain('<img');
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('mobile project budget and schedule retry safely and reopen independently of another project', async ({
    page,
    browser,
    baseURL,
    request,
  }) => {
    test.setTimeout(60000);
    const runId = createRunId('customer-budget-schedule');
    const fresh = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const active = await makePlan(page, 'Budget and schedule fixture');
      const unrelated = await makePlan(page, 'Unrelated fixture');
      const budgetApi = `/api/me/plans/${encodeURIComponent(active)}/budget`;
      const budgetPage = `/budget?plan=${encodeURIComponent(active)}`;
      const schedulePage = `/timeline?plan=${encodeURIComponent(active)}`;
      let writes = 0;
      await page.route(
        url => url.pathname === budgetApi,
        route => {
          if (route.request().method() !== 'POST') {
            return route.continue();
          }
          writes += 1;
          return writes === 1
            ? route.fulfill({
                status: 503,
                json: { error: 'Budget service temporarily unavailable.' },
              })
            : route.continue();
        }
      );
      await page.goto(budgetPage);
      await expect(page.getByRole('heading', { name: 'Start your budget' })).toBeVisible();
      await page.getByRole('button', { name: 'Add your first item' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add item' });
      const save = dialog.getByRole('button', { name: 'Save item' });
      await save.click();
      await expect(dialog.locator('#bp-f-item')).toBeFocused();
      expect(writes).toBe(0);
      await dialog.getByRole('textbox', { name: 'Item', exact: true }).fill('Isolation valve');
      await dialog.locator('#bp-f-estimated').fill('45.50');
      await save.click();
      await expect(dialog.getByRole('alert')).toHaveText('Budget service temporarily unavailable.');
      await expect(dialog.locator('#bp-f-estimated')).toHaveValue('45.50');
      await save.click();
      await expect(dialog).not.toBeVisible();
      await expect(page.getByText('Isolation valve', { exact: true })).toBeVisible();
      expect(writes).toBe(2);

      await page.goto(schedulePage);
      await expect(page.locator('#schedule-project')).toHaveValue(active);
      await page.locator('#add-timeline-event').click();
      await page.locator('#event-title').fill('Confirm isolation valve measurements');
      await page.locator('#event-time').fill('2027-02-01T09:30');
      await page.locator('#event-category').selectOption('inspection');
      await page.locator('#event-form [type=submit]').click();
      await expect(page.locator('#schedule-status')).toHaveText('Schedule saved to project.');

      const reader = await fresh.newPage();
      await privatePage(reader, baseURL, fixture.users.customer);
      await reader.goto(budgetPage);
      await expect(reader.getByText('Isolation valve', { exact: true })).toBeVisible();
      await reader.goto(schedulePage);
      await expect(
        reader.getByText('Confirm isolation valve measurements', { exact: true })
      ).toBeVisible();
      const plans = await loadPlans(reader);
      expect(plans.find(plan => plan.id === active).budgetItems).toMatchObject([
        { item: 'Isolation valve', estimated: 45.5 },
      ]);
      expect(plans.find(plan => plan.id === active).timeline).toHaveLength(1);
      expect(plans.find(plan => plan.id === unrelated).budgetItems ?? []).toEqual([]);
      expect(plans.find(plan => plan.id === unrelated).timeline).toEqual([]);
    } finally {
      try {
        await fresh.close();
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    }
  });

  test('project budget PDF preserves estimates, actual costs, payments and full multi-page descriptions', async ({
    page,
    baseURL,
    request,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('customer-budget-pdf');
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const name = 'Heating replacement report';
      const project = await makePlan(page, name);
      const entries = [
        {
          id: 'estimate',
          category: 'Materials',
          item: 'Inspect the full length of the replacement pipe, including connections, isolation valves, tracing and ventilation. Final item marker.',
          estimated: 100,
          actual: 0,
          paid: 0,
          notes:
            'Keep the inspection notes and confirm the work before ordering. Final notes marker.',
        },
        {
          id: 'actual',
          category: 'Labour',
          item: 'Fitting and testing',
          estimated: 200,
          actual: 220,
          paid: 80,
        },
        ...Array.from({ length: 58 }, (_, index) => ({
          id: `item-${index}`,
          item: `Installation item ${index + 1}`,
          category: 'Materials',
          estimated: 1,
          notes: index === 57 ? `${'check\n'.repeat(78)}Final continuation marker.` : '',
        })),
      ];
      const saved = await postWithCsrf(
        page,
        `/api/me/plans/${encodeURIComponent(project)}/budget`,
        {
          budgetItems: entries,
        }
      );
      expect(saved.ok()).toBe(true);
      await page.goto(`/budget?plan=${encodeURIComponent(project)}`);
      await expect(page.getByText('Fitting and testing', { exact: true })).toBeVisible();

      const downloadReport = async label => {
        await page.locator('#bp-export-menu summary').click();
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          page.getByRole('button', { name: 'Download PDF' }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/^nowtrades-budget-.*\.pdf$/);
        const artifactPath = test.info().outputPath(label);
        await download.saveAs(artifactPath);
        const bytes = await readFile(artifactPath);
        expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
        await test.info().attach(label, { path: artifactPath, contentType: 'application/pdf' });
        return bytes.toString('latin1');
      };
      const report = await downloadReport('no-budget.pdf');
      expect(report).toContain('NowTrades | Project budget');
      expect(report).toContain(name);
      expect(report).not.toContain('Total Spent');
      expect(report).not.toContain('Event Budget Report');
      expect(report).toContain('(Not set) Tj');
      expect(report).not.toContain('Remaining budget');
      expect(report).toContain('(Planned estimates) Tj');
      expect(report).toContain('(£358.00) Tj');
      expect(report).toContain('(Known actual costs) Tj');
      expect(report).toContain('(£220.00) Tj');
      expect(report).toContain('(Committed costs) Tj');
      expect(report).toContain('(£378.00) Tj');
      expect(report).toContain('(Paid) Tj');
      expect(report).toContain('(£80.00) Tj');
      expect(report).toContain('(Left to pay) Tj');
      expect(report).toContain('(£298.00) Tj');
      expect(report.replace(/\) Tj[^\n]*\n(?:[^\n]*\n){0,2}\(/g, ' ')).toContain(
        'Final item marker.'
      );
      expect(report).toContain('Final notes marker.');
      expect(report).toContain('Installation item 58');
      expect(report).toContain('Item continued');
      expect(report).toContain('Final continuation marker.');
      expect((report.match(/\(check\) Tj/g) || []).length).toBe(77);
      expect((report.match(/\/Type\s*\/Page[^s]/g) || []).length).toBeGreaterThan(1);
      expect((report.match(/\(Item \/ category \/ notes\) Tj/g) || []).length).toBeGreaterThan(1);

      await page.getByRole('button', { name: 'Set budget', exact: true }).click();
      await page.locator('#bp-f-total').fill('300');
      await page.getByRole('button', { name: 'Save budget' }).click();
      await expect(page.locator('#bp-budget-dialog')).not.toBeVisible();
      const over = await downloadReport('over-budget.pdf');
      expect(over).toContain('(Over budget by) Tj');
      expect(over).toContain('(£78.00) Tj');
      expect(over).not.toContain('Remaining budget');
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('saved project PDF uses UK money and dates, readable status, and no footer-only page', async ({
    page,
    baseURL,
    request,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('saved-project-pdf');
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const create = async draft => {
        const response = await postWithCsrf(page, '/api/v1/me/plans', draft);
        expect(response.ok()).toBe(true);
        return (await response.json()).plan.id;
      };
      const summary = await create({
        name: 'Heating replacement overview',
        eventType: 'Heating and gas',
        eventDate: '2027-02-01',
        budget: '300',
        location: 'Cardiff',
        guests: 2,
      });
      expect(
        (
          await postWithCsrf(page, `/api/me/plans/${encodeURIComponent(summary)}/budget`, {
            budgetItems: [{ item: 'Isolation valve', estimated: 100, actual: 0, paid: 0 }],
          })
        ).ok()
      ).toBe(true);
      const downloadProject = async (id, artifact) => {
        await page.goto(`/plan?plan=${encodeURIComponent(id)}`);
        const link = page.getByRole('link', { name: 'Download saved project PDF' });
        await expect(link).toHaveAttribute(
          'href',
          `/api/me/plans/${encodeURIComponent(id)}/export`
        );
        const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
        expect(file.suggestedFilename()).toBe(`nowtrades-project-${id}.pdf`);
        const path = test.info().outputPath(artifact);
        await file.saveAs(path);
        await test.info().attach(artifact, { path, contentType: 'application/pdf' });
        const bytes = await readFile(path);
        expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
        const raw = bytes.toString('latin1');
        const pages = (raw.match(/\/Type\s*\/Page\b/g) || []).length;
        const streams = [
          ...raw.matchAll(/<<\s*\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\r?\nstream\r?\n/g),
        ].map(match => {
          const start = match.index + match[0].length;
          return inflateSync(bytes.subarray(start, start + Number(match[1]))).toString('latin1');
        });
        // PDFKit's built-in Helvetica uses WinAnsi hex strings split by kerning
        // offsets within TJ operators. Decode their actual rendered text.
        const text = streams
          .flatMap(stream =>
            [...stream.matchAll(/\[([^\]]*)\]\s*TJ/g)].map(operator =>
              [...operator[1].matchAll(/<([0-9a-f]+)>/gi)]
                .map(fragment => Buffer.from(fragment[1], 'hex').toString('latin1'))
                .join('')
            )
          )
          .join('\n');
        return { pages, text, raw };
      };
      const first = await downloadProject(summary, 'project-summary.pdf');
      expect(first.text).toContain('NowTrades Project');
      expect(first.pages).toBe(1);
      expect(first.raw).toContain('/MediaBox [0 0 595.28 841.89]');
      expect(first.text).toContain('Budget: £300.00');
      expect(first.text).toContain('Project Date: 01/02/2027');
      expect(first.text).toContain('Legacy headcount: 2');
      expect(first.text).not.toContain('Number of Guests');
      expect(first.text).toContain('Isolation valve');
      expect(first.text).toContain('Actual: Not known');
      expect(first.text).toContain('Page 1 of 1');

      const scheduled = await create({
        name: 'Scheduled works',
        eventType: 'Heating',
        budget: '£1,000–£3,000',
        timeline: [{ title: 'Inspect valves', time: '2027-02-01T09:30' }],
        checklist: [{ task: 'Confirm measurements', done: true }],
      });
      const second = await downloadProject(scheduled, 'project-schedule.pdf');
      expect(second.pages).toBe(3);
      expect(second.text).toContain('Budget: £1,000');
      expect(second.text).toContain('£3,000');
      expect(second.text).toContain('[Done] Confirm measurements');
      expect(second.text).toContain('01/02/2027 09:30 - Inspect valves');
      expect(second.text).toContain('Page 3 of 3');
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('malformed preferences reads cannot overwrite saved values and a reload restores editing', async ({
    page,
    request,
    baseURL,
  }) => {
    const runId = createRunId('settings-malformed-read');
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const saved = await postWithCsrf(page, '/api/me/settings', {
        notify: false,
        communityDigestCadence: 'daily',
        browseNudgeOptOut: true,
      });
      expect(saved.ok()).toBe(true);

      let writes = 0;
      page.on('request', outgoing => {
        if (
          outgoing.method() === 'POST' &&
          new URL(outgoing.url()).pathname === '/api/me/settings'
        ) {
          writes += 1;
        }
      });
      await page.route('**/api/me/settings', async route => {
        if (route.request().method() === 'GET') {
          return route.fulfill({ status: 200, json: {} });
        }
        return route.continue();
      });
      await page.goto('/settings');
      await expect(page.locator('#profile-email')).toHaveValue(fixture.users.customer.email);
      const save = page.locator('#save-settings');
      // Even if a stale UI permits a save, the actual stored preferences must
      // not be overwritten by the default values represented by the empty body.
      if (await save.isEnabled()) {
        await save.click();
        await expect(page.locator('#settings-status')).not.toHaveText('');
      }
      const unchanged = await (await page.request.get('/api/me/settings')).json();
      expect(unchanged).toMatchObject({
        notify: false,
        communityDigestCadence: 'daily',
        browseNudgeOptOut: true,
      });
      expect(writes).toBe(0);
      await expect(save).toBeDisabled();
      await expect(page.locator('#newsletter-toggle-btn')).toBeDisabled();
      await expect(page.locator('#settings-status')).toContainText('could not be loaded');

      await page.unroute('**/api/me/settings');
      await page.reload();
      await expect(save).toBeEnabled();
      await expect(page.locator('#notify')).not.toBeChecked();
      await expect(page.locator('#community-digest-cadence')).toHaveValue('daily');
      await expect(page.locator('#browse-nudge-enabled')).not.toBeChecked();
      await page.locator('#community-digest-cadence').selectOption('none');
      await save.click();
      await expect(page.locator('#settings-status')).toHaveText('Preferences saved');
      expect(
        (await (await page.request.get('/api/me/settings')).json()).communityDigestCadence
      ).toBe('none');

      // A failed quiet refresh must also stop further writes, while leaving
      // any edits the user was making visible until they reload.
      await page.locator('#community-digest-cadence').selectOption('immediate');
      await page.route('**/api/me/settings', route =>
        route.request().method() === 'GET'
          ? route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } })
          : route.continue()
      );
      await page.locator('#profile-firstName').fill('Synthetic updated name');
      await page.locator('#profile-save-btn').click();
      await expect(page.locator('#profile-status')).toHaveText('Changes saved');
      await expect(save).toBeDisabled();
      await expect(page.locator('#community-digest-cadence')).toHaveValue('immediate');
      await expect(page.locator('#newsletter-toggle-btn')).toBeDisabled();
      await expect(page.locator('#settings-status')).toContainText('could not be loaded');
      expect(writes).toBe(1);
      expect(
        (await (await page.request.get('/api/me/settings')).json()).communityDigestCadence
      ).toBe('none');
      await page.unroute('**/api/me/settings');
      await page.reload();
      await expect(save).toBeEnabled();
      await expect(page.locator('#community-digest-cadence')).toHaveValue('none');
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('stale account settings cannot change the newly signed-in account profile or preferences', async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(60000);
    const runId = createRunId('settings-stale-first');
    const secondId = createRunId('settings-stale-next');
    try {
      const first = await seedBackendFixtures(request, runId);
      const second = await seedBackendFixtures(request, secondId);
      await privatePage(page, baseURL, second.users.customer);
      const original = await (await page.request.get('/api/profile')).json();
      const originalSettings = await (await page.request.get('/api/me/settings')).json();
      await loginAs(page, first.users.customer);
      // Hold the first actual profile response while the session changes.
      // The second settings read must be bound to that first account.
      await page.route('**/api/profile', async route => {
        if (route.request().method() !== 'GET') return route.continue();
        const oldProfile = await route.fetch();
        expect(oldProfile.ok()).toBe(true);
        await loginAs(page, second.users.customer);
        await route.fulfill({ response: oldProfile });
      });
      await page.goto('/settings');
      await expect(page.locator('#profile-load-error')).toBeVisible();
      await expect(page.locator('#profile-form')).toBeHidden();
      await page.unroute('**/api/profile');
      await loginAs(page, first.users.customer);
      await page.reload();
      await expect(page.locator('#profile-email')).toHaveValue(first.users.customer.email);
      await page.locator('#profile-firstName').fill('Stale synthetic name');
      await loginAs(page, second.users.customer);
      const attempted = page.waitForResponse(
        res => res.request().method() === 'PUT' && new URL(res.url()).pathname === '/api/profile'
      );
      await page.locator('#profile-save-btn').click();
      const rejected = await attempted;
      expect(rejected.status()).toBe(409);
      await expect(page.locator('#profile-status')).toContainText(/account.*changed/i);
      const unchanged = await (await page.request.get('/api/profile')).json();
      expect(unchanged.id).toBe(original.id);
      expect(unchanged.firstName).toBe(original.firstName);
      await expect(page.locator('#profile-email')).toHaveValue(first.users.customer.email);
      await page.locator('#save-settings').click();
      await expect(page.locator('#settings-status')).toContainText(/account.*changed/i);

      const settingsRejected = await page.request.post('/api/me/settings', {
        headers: {
          ...E2E_HEADERS,
          'x-csrf-token': 'backend-e2e-csrf-token',
          'X-Settings-Account': first.users.customer.id,
        },
        data: { notify: !originalSettings.notify },
      });
      expect(settingsRejected.status()).toBe(409);
      expect((await (await page.request.get('/api/me/settings')).json()).notify).toBe(
        originalSettings.notify
      );

      // These disposable accounts have the same fixture password, so password
      // verification alone is not an account identity check for a stale form.
      expect(first.users.customer.password).toBe(second.users.customer.password);
      const passwordRejected = await page.request.post('/api/auth/change-password', {
        headers: {
          ...E2E_HEADERS,
          'x-csrf-token': 'backend-e2e-csrf-token',
          'X-Settings-Account': first.users.customer.id,
        },
        data: {
          currentPassword: first.users.customer.password,
          newPassword: 'SyntheticPassword42!safe',
        },
      });
      expect(passwordRejected.status()).toBe(409);
      await loginAs(page, second.users.customer);

      const staleAvatar = await page.request.post('/api/profile/avatar', {
        headers: {
          ...E2E_HEADERS,
          'x-csrf-token': 'backend-e2e-csrf-token',
          'X-Settings-Account': first.users.customer.id,
        },
        multipart: {
          avatar: {
            name: 'fixture.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('Synthetic nonimage'),
          },
        },
      });
      expect(staleAvatar.status()).toBe(409);
      const staleRemoval = await page.request.delete('/api/profile/avatar', {
        headers: {
          ...E2E_HEADERS,
          'x-csrf-token': 'backend-e2e-csrf-token',
          'X-Settings-Account': first.users.customer.id,
        },
      });
      expect(staleRemoval.status()).toBe(409);

      await page.reload();
      await expect(page.locator('#profile-email')).toHaveValue(second.users.customer.email);
      await page.locator('#profile-firstName').fill('Updated synthetic name');
      await page.locator('#profile-save-btn').click();
      await expect(page.locator('#profile-status')).toContainText('Changes saved');
      expect((await (await page.request.get('/api/profile')).json()).firstName).toBe(
        'Updated synthetic name'
      );

      const currentHeaders = {
        ...E2E_HEADERS,
        'x-csrf-token': 'backend-e2e-csrf-token',
        'X-Settings-Account': second.users.customer.id,
      };
      const syntheticPassword = 'SyntheticPassword42!safe';
      const updated = await page.request.post('/api/auth/change-password', {
        headers: currentHeaders,
        data: { currentPassword: second.users.customer.password, newPassword: syntheticPassword },
      });
      expect(updated.ok()).toBe(true);
      expect((await updated.json()).reauthRequired).toBe(true);
      await loginAs(page, { ...second.users.customer, password: syntheticPassword });
      const restored = await page.request.post('/api/auth/change-password', {
        headers: currentHeaders,
        data: { currentPassword: syntheticPassword, newPassword: second.users.customer.password },
      });
      expect(restored.ok()).toBe(true);
      await loginAs(page, second.users.customer);
      expect((await (await page.request.get('/api/profile')).json()).id).toBe(
        second.users.customer.id
      );
    } finally {
      await cleanupBackendFixtures(request, secondId);
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('self-service role conversion rejects a stale customer form and upgrades only the current account', async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('settings-convert-first');
    const secondId = createRunId('settings-convert-next');
    try {
      const first = await seedBackendFixtures(request, runId);
      const second = await seedBackendFixtures(request, secondId);
      await privatePage(page, baseURL, first.users.customer);
      await page.goto('/settings');
      await expect(page.locator('#profile-email')).toHaveValue(first.users.customer.email);
      await page.locator('#account-type-pill-supplier').click();
      await page.locator('#at-company').fill('Synthetic trade business');
      await page.locator('#at-category').selectOption('Plumbing');
      await page.locator('#at-location').fill('Cardiff');
      await loginAs(page, second.users.customer);
      const attempted = page.waitForResponse(
        res =>
          new URL(res.url()).pathname.endsWith('/settings/account-type') &&
          res.request().method() === 'POST'
      );
      await page.locator('#account-type-supplier-submit').click();
      expect((await attempted).status()).toBe(409);
      await expect(page.locator('#account-type-supplier-status')).toContainText(
        /account.*changed/i
      );
      expect((await (await page.request.get('/api/v1/auth/me')).json()).user.role).toBe('customer');

      await page.reload();
      await expect(page.locator('#profile-email')).toHaveValue(second.users.customer.email);
      await page.locator('#account-type-pill-supplier').click();
      await page.locator('#at-company').fill('Synthetic approved fixture trade');
      await page.locator('#at-category').selectOption('Plumbing');
      await page.locator('#at-location').fill('Cardiff');
      const converted = page.waitForResponse(
        res =>
          new URL(res.url()).pathname.endsWith('/settings/account-type') &&
          res.request().method() === 'POST'
      );
      await page.locator('#account-type-supplier-submit').click();
      const result = await converted;
      expect(result.ok(), await result.text()).toBe(true);
      await expect
        .poll(async () => (await (await page.request.get('/api/v1/auth/me')).json()).user?.role)
        .toBe('supplier');
      await loginAs(page, first.users.customer);
      expect((await (await page.request.get('/api/v1/auth/me')).json()).user.role).toBe('customer');
    } finally {
      await cleanupBackendFixtures(request, secondId);
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('customer account deletion is tied to the confirmed email, and the data access request is reachable', async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('settings-delete-first');
    const secondId = createRunId('settings-delete-next');
    try {
      const first = await seedBackendFixtures(request, runId);
      const second = await seedBackendFixtures(request, secondId);
      await privatePage(page, baseURL, first.users.customer);
      await page.goto('/data-rights');
      await page.locator('a[href*="Data%20Access%20Request"]').click();
      await expect(page.locator('#contact-subject')).toHaveValue('Data Access Request');
      // Do not submit an external request. Continue with the two synthetic accounts only.
      await page.goto('/settings');
      const openConfirm = async email => {
        await expect(page.locator('#profile-email')).toHaveValue(email);
        await page.locator('#delete-account-btn').click();
        await page.locator('#delete-step1-next').click();
        await page.locator('#delete-email-input').fill(email);
        await page.locator('#delete-step2-next').click();
        await expect(page.locator('#delete-step-3')).toBeVisible();
      };
      await openConfirm(first.users.customer.email);
      await loginAs(page, second.users.customer);
      const stale = page.waitForResponse(
        res => res.request().method() === 'DELETE' && new URL(res.url()).pathname === '/api/profile'
      );
      await page.locator('#delete-step3-confirm').click();
      expect([400, 409]).toContain((await stale).status());
      expect((await (await page.request.get('/api/profile')).json()).id).toBe(
        second.users.customer.id
      );
      await loginAs(page, first.users.customer);
      await page.reload();
      await openConfirm(first.users.customer.email);
      // A successful proxy response without a real API acknowledgement is not
      // evidence that deletion happened. Never clear the device or claim success.
      await page.route('**/api/profile', route =>
        route.request().method() === 'DELETE'
          ? route.fulfill({ status: 200, json: {} })
          : route.continue()
      );
      await page.locator('#delete-step3-confirm').click();
      await expect(page.locator('#delete-step3-error')).toContainText(/could not confirm/i);
      expect((await (await page.request.get('/api/profile')).json()).id).toBe(
        first.users.customer.id
      );
      await page.unroute('**/api/profile');
      const removed = page.waitForResponse(
        res => res.request().method() === 'DELETE' && new URL(res.url()).pathname === '/api/profile'
      );
      await page.locator('#delete-step3-confirm').click();
      expect((await removed).ok()).toBe(true);
      await expect(page).toHaveURL(/deleted=1/);
      const noLongerSignedIn = await page.request.get('/api/profile');
      expect(noLongerSignedIn.ok()).toBe(false);
      await loginAs(page, second.users.customer);
      expect((await (await page.request.get('/api/profile')).json()).id).toBe(
        second.users.customer.id
      );
    } finally {
      await cleanupBackendFixtures(request, secondId);
      await cleanupBackendFixtures(request, runId);
    }
  });
});

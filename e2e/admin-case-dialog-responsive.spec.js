import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const fixtureScripts = new Set([
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/pages/admin-reports-init.js',
  '/assets/js/pages/admin-moderation-init.js',
  '/assets/js/pages/admin-tickets-init.js',
  '/assets/js/pages/admin-marketplace-init.js',
  '/assets/js/pages/admin-marketplace-dom-init.js',
  '/assets/js/pages/admin-external-contacts-init.js',
]);

async function fixture(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const writes = [];
  const ticket = {
    id: 'ticket-fixture',
    senderName: 'Fixture sender',
    subject: 'Synthetic ticket',
    message: 'A synthetic message. '.repeat(8),
    status: 'open',
    priority: 'medium',
    accountTier: 'free',
    assignedTo: null,
    responses: [],
    createdAt: '2026-01-01T00:00:00Z',
  };
  const enquiry = {
    id: 'contact-fixture',
    senderName: 'Fixture sender',
    senderEmail: 'fixture@example.invalid',
    subject: 'Synthetic enquiry',
    message: 'Synthetic enquiry message. '.repeat(5),
    status: 'new',
    responses: [],
    createdAt: '2026-01-01T00:00:00Z',
  };
  const report = {
    id: 'report-fixture',
    type: 'message',
    reason: 'Synthetic report',
    reportedBy: 'fixture-reporter',
    status: 'pending',
    createdAt: '2026-01-01T00:00:00Z',
  };
  const listing = {
    id: 'listing-fixture',
    title: 'Synthetic listing',
    description: 'Fixture listing description',
    category: 'tools',
    condition: 'good',
    status: 'active',
    approved: true,
    price: 10,
    createdAt: '2026-01-01T00:00:00Z',
    images: [],
  };
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const pageFile = ['/admin-moderation', '/admin-tickets', '/admin-marketplace'].includes(
        url.pathname
      )
        ? resolve('public', url.pathname.slice(1) + '.html')
        : null;
      const assetFile =
        /^\/assets\/css\/[\w.-]+\.css$/.test(url.pathname) || fixtureScripts.has(url.pathname)
          ? resolve('public', url.pathname.slice(1))
          : null;
      const file = pageFile || assetFile;
      return file && existsSync(file) ? route.fulfill({ path: file }) : route.abort();
    }
    if (route.request().method() !== 'GET') {
      writes.push([route.request().method(), url.pathname]);
      return route.fulfill({ status: 400, json: { error: 'Fixture prohibits writes' } });
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'staff-fixture', name: 'Fixture staff', role: 'admin', verified: true },
        },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/reports')
      return route.fulfill({ json: { items: [report], pagination: { total: 1, totalPages: 1 } } });
    if (url.pathname === '/api/admin/tickets') return route.fulfill({ json: { items: [ticket] } });
    if (url.pathname === '/api/admin/contact-enquiries')
      return route.fulfill({ json: { items: [enquiry] } });
    if (url.pathname === '/api/admin/marketplace/listings')
      return route.fulfill({ json: { listings: [listing] } });
    return route.fulfill({ json: { items: [], counts: {}, total: 0 } });
  });
  return writes;
}

async function checkDialog(page, dialog, opener, fields, lastName) {
  await opener.click();
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async el => {
    await Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter(a => a.effect?.getTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => {}))
    );
  });
  const panel = dialog.locator(':scope > .modal');
  const close = dialog.locator('.modal-close');
  const last = dialog.getByRole('button', { name: lastName, exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  for (const field of fields) {
    const name = { name: field, exact: true };
    const control = dialog
      .getByRole('combobox', name)
      .or(dialog.getByRole('textbox', name))
      .or(dialog.getByRole('spinbutton', name));
    await expect(control).toBeAttached();
    await control.focus();
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual((await page.viewportSize()).width + 1);
    expect(box.height, field).toBeGreaterThanOrEqual(43.99);
    const visibleHeight = await control.evaluate(el => {
      const r = el.getBoundingClientRect();
      const parent = el.closest('.modal').getBoundingClientRect();
      return Math.min(r.bottom, parent.bottom, innerHeight) - Math.max(r.top, parent.top, 0);
    });
    expect(visibleHeight).toBeGreaterThan(0);
  }
  // Keyboard access to every form action, even if scrolling is needed.
  for (const button of await dialog.getByRole('button').all()) {
    if (!(await button.isVisible()) || !(await button.isEnabled())) continue;
    await button.focus();
    const box = await button.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
}

for (const [width, text] of [
  [320, 100],
  [320, 200],
  [390, 100],
  [1440, 100],
]) {
  test(`report, ticket and listing editors fit ${width}px at ${text}% text and return focus`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const writes = await fixture(page, baseURL);
    async function visit(path) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    }
    await visit('/admin-moderation?tab=reports');
    const reportButton = page
      .locator('#reportsContainer')
      .getByRole('button', { name: 'Resolve', exact: true });
    await checkDialog(
      page,
      page.getByRole('dialog', { name: 'Resolve Report' }),
      reportButton,
      ['Resolution', 'Record action', 'Notes (optional)'],
      'Cancel'
    );
    await visit('/admin-tickets?tab=tickets');
    const ticketButton = page
      .locator('#ticketsContainer')
      .getByRole('button', { name: 'Manage', exact: true });
    await checkDialog(
      page,
      page.getByRole('dialog', { name: 'Manage Ticket' }),
      ticketButton,
      ['Status', 'Priority', 'Assigned To', 'Reply to user'],
      'Send Reply'
    );
    await visit('/admin-tickets?tab=contacts');
    const contactButton = page
      .locator('#contactsContainer')
      .getByRole('button', { name: 'Manage', exact: true });
    await checkDialog(
      page,
      page.getByRole('dialog', { name: 'Synthetic enquiry' }),
      contactButton,
      ['Status', 'Reply to Fixture sender — sends email via Postmark'],
      'Send Reply'
    );
    await visit('/admin-marketplace');
    const listingButton = page
      .locator('#listings-container')
      .getByRole('button', { name: 'Edit', exact: true });
    await checkDialog(
      page,
      page.getByRole('dialog', { name: 'Edit Listing' }),
      listingButton,
      ['Title', 'Description', 'Price (£)', 'Location', 'Category', 'Condition', 'Status'],
      'Cancel'
    );
    expect(writes).toEqual([]);
  });
}

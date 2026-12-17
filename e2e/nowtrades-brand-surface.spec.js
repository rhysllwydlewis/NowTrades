import { expect, test } from '@playwright/test';
import { cleanupBackendFixtures, createRunId, loginAs, seedBackendFixtures } from './helpers/backend-fixtures.js';

const retiredBrand = /\bevent[\s-]*flow(?:\.co\.uk)?\b/i;
const publicPages = [
  ['/', /NowTrades/, 390],
  ['/for-suppliers', /NowTrades/, 390],
  ['/guides', /Home Improvement Guides/, 1440],
  ['/articles/choosing-a-tradesperson', /tradesperson/i, 390],
  ['/community', /NowTrades Community/, 1440],
  ['/suppliers', /local tradespeople/i, 1440],
  ['/public-calendar', /Public Events Calendar/i, 390],
  ['/marketplace', /Trade Marketplace/i, 1440],
];

async function onlyLocal(page, context, baseURL) {
  const origin = new URL(baseURL).origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(url => url.origin !== origin, route => route.abort());
}

async function checkShell(page, path, title) {
  const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
  expect(response?.status()).toBe(200);
  expect(response?.headers()['x-nowtrades-fixture-fallback']).toBeUndefined();
  await expect(page).toHaveURL(url => url.pathname === path);
  await expect(page).toHaveTitle(title);
  await expect(page).not.toHaveTitle(retiredBrand);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

for (const [path, title, width] of publicPages) {
  test(`public brand shell and local navigation on ${path}`, async ({ page, context, baseURL }) => {
    await onlyLocal(page, context, baseURL);
    await page.setViewportSize({ width, height: 900 });
    await checkShell(page, path, title);
    // The fixture serves the Community source shell without its production canonical metadata.
    if (path !== '/community') {
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href', new URL(path, 'https://nowtrades.com').href
      );
    }
    const headings = await page.getByRole('heading').allTextContents();
    expect(headings.join(' ')).not.toMatch(retiredBrand);
    const references = await page.locator('a[href]:visible').evaluateAll(links =>
      links.map(link => ({ address: link.href, label: link.getAttribute('aria-label') || link.textContent }))
    );
    expect(references.map(({ label }) => label.trim()).filter(Boolean).length).toBeGreaterThan(0);
    const retired = references.filter(({ address }) => {
      const url = new URL(address);
      return ['event-flow.co.uk', 'www.event-flow.co.uk'].includes(url.hostname);
    });
    expect(retired).toEqual([]);
  });
}

test('legal pages name NowTrades and VEXI and link to the local contact form', async ({
  page, context, baseURL,
}) => {
  await onlyLocal(page, context, baseURL);
  for (const path of ['/legal', '/privacy', '/terms', '/data-rights']) {
    await checkShell(page, path, /NowTrades/);
    const pageText = await page.locator('body').innerText();
    expect(pageText).toMatch(/\bVEXI\b/);
    expect(pageText).not.toMatch(retiredBrand);
    if (path !== '/data-rights') {
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href', new URL(path, 'https://nowtrades.com').href
      );
    }
  }
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/i);
  await page.getByRole('link', { name: 'Contact Us', exact: true }).last().click();
  await checkShell(page, '/contact', /Contact NowTrades/);
  await expect(page.locator('#contact-form').getByRole('button', { name: 'Send message' })).toBeVisible();
});

test('public age eligibility is consistent across the Legal Hub, Privacy Notice and Terms', async ({
  page, context, baseURL,
}) => {
  await onlyLocal(page, context, baseURL);
  await checkShell(page, '/legal', /NowTrades/);
  await expect(page.getByText('NowTrades is restricted to users aged 18 years or older.')).toBeVisible();
  await checkShell(page, '/privacy', /NowTrades/);
  const privacyEligibility = page.getByText(/NowTrades is for people aged 18 or over/);
  await expect(privacyEligibility).toBeVisible();
  await expect(page.getByText(/collected personal data from someone under 18/)).toBeVisible();
  await privacyEligibility.getByRole('link', { name: 'Terms of Service' }).click();
  await expect(page).toHaveURL(url => url.pathname === '/terms');
  await expect(page.getByText('NowTrades services are restricted to users aged 18 years or older.')).toBeVisible();
  await page.getByText(/NowTrades sets this minimum age/).getByRole('link', { name: 'Privacy Notice' }).click();
  await expect(page).toHaveURL(url => url.pathname === '/privacy');
  const report = page.getByText(/collected personal data from someone under 18/);
  await expect(report).toContainText(/investigate promptly/);
  await report.getByRole('link', { name: 'the contact form' }).click();
  await expect(page).toHaveURL(url => url.pathname === '/contact' && url.hash === '#contact-form');
  await expect(page.locator('#contact-form').getByRole('button', { name: 'Send message' })).toBeVisible();
});

test.describe('Rendered public hubs and signed-in brand shells @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires real isolated account fixtures');

  for (const [path, title] of [
    ['/categories', 'Find trades by category | NowTrades'],
    ['/locations', 'Tradespeople by UK City | NowTrades'],
  ]) {
    test(`the actual server renders the ${path} public hub`, async ({ page, context, baseURL }) => {
      await onlyLocal(page, context, baseURL);
      await checkShell(page, path, title);
      const href = await page.locator('link[rel="canonical"]').getAttribute('href');
      expect(new URL(href, baseURL).pathname).toBe(path);
    });
  }

  for (const [role, path, title, heading] of [
    ['customer', '/dashboard/customer', /NowTrades/i, '#welcome-heading'],
    ['supplier', '/dashboard/supplier', /NowTrades/i, '#welcome-heading'],
    ['admin', '/admin', /NowTrades/i, '#adhGreeting'],
  ]) {
    test(`${role} gets the branded ${path} after signing in`, async ({ page, context, request, baseURL }) => {
      const runId = createRunId(`brand-${role}`);
      try {
        const fixtures = await seedBackendFixtures(request, runId, { supplierTrade: true });
        await onlyLocal(page, context, baseURL);
        await page.setViewportSize({ width: 390, height: 900 });
        await loginAs(page, fixtures.users[role]);
        await checkShell(page, path, title);
        await expect(page.locator(heading)).toBeVisible();
        const publicHeadings = await page.getByRole('heading').allTextContents();
        expect(publicHeadings.join(' ')).not.toMatch(retiredBrand);
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    });
  }
});

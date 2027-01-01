import { test, expect } from '@playwright/test';

const origin = 'https://admin-layout-fixture.test';
const scripts = new Set([
  'admin-shared.js',
  'admin-tabs.js',
  'admin-pager.js',
  'admin-campaigns-init.js',
  'admin-campaigns-automation-init.js',
  'admin-emails-init.js',
  'admin-tickets-init.js',
]);

async function serve(page, tickets = []) {
  await page.route('**/*', route => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (['/admin-content', '/admin-emails', '/admin-tickets'].includes(pathname))
      return route.fulfill({ path: `public${pathname}.html`, contentType: 'text/html' });
    if (
      (pathname.startsWith('/assets/css/') && pathname.endsWith('.css')) ||
      (pathname.startsWith('/assets/js/') && scripts.has(pathname.split('/').pop()))
    )
      return route.fulfill({ path: `public${pathname}` });
    if (pathname === '/api/admin/tickets') return route.fulfill({ json: { items: tickets } });
    if (pathname.endsWith('/preview'))
      return route.fulfill({ json: { ok: true, html: '<p>Local preview only</p>' } });
    if (pathname.endsWith('/automation'))
      return route.fulfill({
        json: { ok: true, automation: { enabled: false, cadence: 'monthly', dayOfMonth: 28 } },
      });
    if (pathname.endsWith('/recipient-count')) return route.fulfill({ json: { total: 2 } });
    if (pathname.startsWith('/api/')) return route.fulfill({ json: { items: [], summary: {} } });
    return route.abort();
  });
}

async function withinPage(page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  ).toBeLessThanOrEqual(1);
}

for (const [width, text] of [
  [320, 100],
  [390, 100],
  [768, 100],
  [1440, 100],
  [390, 200],
]) {
  test(`content heading and populated campaign fit ${width}px with ${text}% root text`, async ({
    page,
  }) => {
    await serve(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${origin}/admin-content`);
    const enlarge = () => page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    await enlarge();
    const heading = page.getByRole('heading', { level: 1, name: 'Content Management' });
    for (const word of ['Content', 'Management']) {
      expect(
        await heading.evaluate((el, word) => {
          const range = document.createRange();
          const start = el.firstChild.textContent.indexOf(word);
          range.setStart(el.firstChild, start);
          range.setEnd(el.firstChild, start + word.length);
          return range.getClientRects().length;
        }, word)
      ).toBe(1);
    }
    const back = await page
      .getByRole('link', { name: /Back to Dashboard/ })
      .first()
      .boundingBox();
    expect(back.height).toBeGreaterThanOrEqual(44);
    await withinPage(page);
    await page.goto(`${origin}/admin-emails?tab=campaigns`);
    await enlarge();
    await page.locator('#campaignSubject').fill('Planned maintenance '.repeat(9));
    await page.locator('#campaignTitle').fill('Planned works');
    await page.locator('#campaignBodyText').fill('A detailed fixture body. '.repeat(40));
    await page.locator('#campaignCtaUrl').fill('invalid-url');
    await expect(page.locator('#campaignCtaUrl')).toHaveClass(/campaigns-input--error/);
    await page.locator('#automationCadence').selectOption('monthly');
    await page.locator('#automationDayOfMonth').fill('28');
    await page.locator('#refreshPreviewBtn').click();
    await expect(
      page.frameLocator('#campaignPreviewFrame').getByText('Local preview only')
    ).toBeVisible();
    for (const toggle of ['previewMobileBtn', 'previewDesktopBtn']) {
      await page.locator('#' + toggle).click();
      await expect(page.locator('#' + toggle)).toHaveAttribute('aria-pressed', 'true');
      await withinPage(page);
      const outside = await page.locator('#emailTabCampaigns').evaluate(panel =>
        Array.from(panel.querySelectorAll('button, input, select, textarea, iframe'))
          .filter(el => {
            const box = el.getBoundingClientRect();
            return (
              box.width && (box.left < -1 || box.right > window.innerWidth + 1 || box.width < 12)
            );
          })
          .map(el => el.id)
      );
      expect(outside).toEqual([]);
    }
  });
}

test('ticket queue has a section heading and one empty or filtered message', async ({ page }) => {
  const tickets = [];
  await serve(page, tickets);
  await page.goto(`${origin}/admin-tickets`);
  const queue = page.locator('#panel-tickets');
  await expect(queue.getByRole('heading', { level: 2, name: 'Support ticket queue' })).toHaveCount(
    1
  );
  const state = queue.getByRole('status').filter({ hasText: /No (support )?tickets/ });
  await expect(state).toHaveText('No support tickets yet.');
  tickets.push({ id: 'test-1', subject: 'Fixture ticket', status: 'open', priority: 'normal' });
  await page.locator('#refreshTicketsBtn').click();
  await expect(queue.locator('#ticketsContainer')).toContainText('Fixture ticket');
  await page.locator('#statusFilter').selectOption('closed');
  await expect(state).toHaveText('No tickets match your current filters.');
  await expect(queue.locator('.admin-pager')).toBeHidden();
  await expect(queue.getByRole('heading', { level: 3 })).toHaveCount(0);
});

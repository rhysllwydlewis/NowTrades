const { expect, test } = require('@playwright/test');

for (const width of [390, 1440]) {
  test(`public trade dashboard links open sign-in instead of an unauthorized page at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });

    for (const [route, label] of [
      ['/', 'Manage job enquiries'],
      ['/for-suppliers', 'Open your dashboard'],
    ]) {
      await page.goto(route);
      const reject = page.locator('#cookie-consent-reject');
      if (await reject.isVisible()) {
        await reject.click();
      }
      await Promise.all([
        page.waitForURL(url => url.pathname === '/auth', { waitUntil: 'domcontentloaded' }),
        page.getByRole('link', { name: label, exact: true }).click(),
      ]);
      expect(new URL(page.url()).searchParams.get('redirect')).toBe('/dashboard/supplier');
      await expect(page.locator('#login-form')).toBeVisible();
    }
  });

  test(`FAQ filters line up with the questions and still work at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/faq');
    await expect(page.locator('#faq-results')).toHaveText('6 questions found');

    const filters = await page.locator('#nt-faq-tools').boundingBox();
    const questions = await page.locator('#nt-faq-questions').boundingBox();
    expect(filters).not.toBeNull();
    expect(questions).not.toBeNull();
    expect(Math.abs(filters.x - questions.x)).toBeLessThan(1);
    expect(Math.abs(filters.width - questions.width)).toBeLessThan(1);

    const search = page.getByRole('searchbox', { name: 'Search questions' });
    await search.fill('quote');
    await expect(page.getByText('How do I request a quote?')).toBeVisible();
    await page.getByLabel('Topic').selectOption('account');
    await expect(page.getByText('How do I request a quote?')).toBeHidden();
    await expect(page.getByText('No matching questions.', { exact: false })).toBeVisible();
    await search.clear();
    await expect(page.locator('#faq-results')).toHaveText('3 questions found');
  });
}

test('legal hub uses the NowTrades accents and keeps its partner link on this site', async ({
  page,
}) => {
  await page.goto('/legal');
  await expect(page.getByText('Legal', { exact: true }).and(page.locator('.lh-eyebrow'))).toHaveCSS(
    'color',
    'rgb(32, 63, 82)'
  );
  await expect(
    page.locator('main').getByRole('link', { name: 'NowTrades/partner' })
  ).toHaveAttribute('href', '/partner/');
});

test('About page body links look interactive without relying on hover', async ({ page }) => {
  await page.goto('/about');
  const textLink = page.locator('main').getByRole('link', { name: 'find local tradespeople', exact: true });
  await expect(textLink).toHaveCSS('text-decoration-line', 'underline');
  await expect(textLink).toHaveAttribute('href', '/suppliers');
});

for (const width of [320, 390, 767, 768, 1024, 1440]) {
  test(`legal documents stay within their reading column at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/privacy', '/terms', '/data-rights']) {
      await page.goto(path);
      await expect(page.locator('.legal-doc-layout > .card')).toBeVisible();
      const geometry = await page.locator('.legal-doc-layout > .card').evaluate(card => {
        const cardRect = card.getBoundingClientRect();
        const layout = card.parentElement.getBoundingClientRect();
        const headings = Array.from(card.querySelectorAll('h2, h3'), heading => {
          const bounds = heading.getBoundingClientRect();
          return bounds.left >= cardRect.left && bounds.right <= cardRect.right + 1;
        });
        const tables = Array.from(card.querySelectorAll('.legal-table-wrap'), table => {
          const bounds = table.getBoundingClientRect();
          return bounds.right <= cardRect.right + 1 && table.tabIndex === 0;
        });
        return { cardRight: cardRect.right, layoutRight: layout.right, headings, tables };
      });
      expect(geometry.cardRight, path).toBeLessThanOrEqual(geometry.layoutRight + 1);
      expect(geometry.cardRight, path).toBeLessThanOrEqual(width + 1);
      expect(geometry.headings.every(Boolean), path).toBe(true);
      expect(geometry.tables.every(Boolean), path).toBe(true);
    }
  });
}

test('legal hub data rights link fits neatly at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/legal');
  const link = page.getByRole('link', { name: 'GDPR rights guide →', exact: true });
  await expect(link).toHaveAttribute('href', '/data-rights');
  const dimensions = await link.evaluate(el => ({
    client: el.clientWidth,
    scroll: el.scrollWidth,
    height: el.getBoundingClientRect().height,
  }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
  expect(dimensions.height).toBeGreaterThanOrEqual(44);
});

for (const width of [320, 768]) {
  test(`legal reading column accepts enlarged text at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/privacy');
    const card = page.locator('.legal-doc-layout > .card');
    await expect(card).toBeVisible();
    const normal = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    );
    await page.evaluate(() =>
      document.documentElement.style.setProperty('font-size', '200%', 'important')
    );
    await expect
      .poll(() =>
        page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize))
      )
      .toBeCloseTo(normal * 2);
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    const geometry = await card.evaluate(el => ({
      right: el.getBoundingClientRect().right,
      parentRight: el.parentElement.getBoundingClientRect().right,
      widths: Array.from(el.querySelectorAll('.legal-table-wrap'), wrapper => ({
        width: wrapper.clientWidth,
        scroll: wrapper.scrollWidth,
        focusable: wrapper.tabIndex === 0,
        scrolling: getComputedStyle(wrapper).overflowX === 'auto',
      })),
    }));
    expect(geometry.right).toBeLessThanOrEqual(geometry.parentRight + 1);
    expect(geometry.right).toBeLessThanOrEqual(width + 1);
    expect(geometry.widths.length).toBe(2);
    for (const table of geometry.widths) {
      expect(table.width).toBeGreaterThan(0);
      expect(table.focusable && table.scrolling).toBe(true);
    }
  });
}

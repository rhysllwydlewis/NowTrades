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
  const textLink = page.locator('main').getByRole('link', { name: 'Browse local tradespeople' });
  await expect(textLink).toHaveCSS('text-decoration-line', 'underline');
  await expect(textLink).toHaveAttribute('href', '/suppliers');
});

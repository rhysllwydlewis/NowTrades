import { expect, test } from '@playwright/test';

async function guestPage(page, context, baseURL, width = 1440) {
  await page.setViewportSize({ width, height: 975 });
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
}

test('featured guides only change when requested, keeping keyboard focus and reduced-motion support', async ({
  page,
  context,
  baseURL,
}) => {
  await guestPage(page, context, baseURL);
  await page.goto('/guides');
  const card = page.locator('#hero-card-left .hero-side-card');
  await expect(card).toBeVisible();
  const originalSlug = await card.getAttribute('data-guide-slug');
  await card.focus();
  // The old five-second timer replaced this link and sent keyboard focus to body.
  await page.waitForTimeout(5600);
  await expect(card).toHaveAttribute('data-guide-slug', originalSlug);
  await expect(card).toBeFocused();

  const next = page.getByRole('button', { name: 'Next featured guides' });
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(card).not.toHaveAttribute('data-guide-slug', originalSlug);
  await expect(next).toBeFocused();
  await expect(page.locator('#hero-guides-status')).toContainText('Featured guides:');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(
    await page
      .locator('.guide-card')
      .first()
      .evaluate(el => getComputedStyle(el).animationName)
  ).toBe('none');
  const nextSlug = await card.getAttribute('data-guide-slug');
  await next.press('Enter');
  await expect(card).not.toHaveAttribute('data-guide-slug', nextSlug);
  await expect(next).toBeFocused();
});

test('the guides account prompt traps keyboard focus and returns it to the chosen tool', async ({
  page,
  context,
  baseURL,
}) => {
  await guestPage(page, context, baseURL);
  await page.goto('/guides');
  const budget = page.locator('.guides-tool-card[href="/budget"]');
  await budget.focus();
  await page.keyboard.press('Enter');
  const modal = page.getByRole('dialog', { name: 'Sign in to use this tool' });
  await expect(modal).toBeVisible();
  const close = modal.getByRole('button', { name: 'Close', exact: true });
  const last = modal.getByRole('button', { name: 'Continue browsing guides' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(budget).toBeFocused();
});

test('public trade and FAQ pages use the approved wordmark and the shared footer has a distinct operator link', async ({
  page,
  context,
  baseURL,
}) => {
  await guestPage(page, context, baseURL, 390);
  for (const route of ['/for-suppliers', '/faq']) {
    await page.goto(route);
    const brand = page.locator('header.ef-header .ef-brand');
    await expect(brand.locator('img[alt="NowTrades"]')).toHaveAttribute(
      'src',
      /\/assets\/nowtrades\/logo\.svg/
    );
    await expect(brand.locator('.nt-mark')).toHaveCount(0);
    await expect(brand).toHaveAccessibleName('NowTrades home');
  }
  for (const route of ['/', '/pricing', '/guides', '/exchange-info']) {
    await page.goto(route);
    const operator = page.locator('.nt-site-footer-brand p a[href="https://vexi.co.uk"]');
    await expect(operator).toBeVisible();
    expect(await operator.evaluate(el => getComputedStyle(el).textDecorationLine)).toContain(
      'underline'
    );
  }
});

test('pricing explains trade services and does not imply an unsupported deadline or popularity ranking', async ({
  page,
  context,
  baseURL,
}) => {
  await guestPage(page, context, baseURL);
  await page.goto('/pricing');
  await expect(page.getByText('Up to 3 service listings', { exact: true })).toBeVisible();
  await expect(page.getByText('Up to 50 service listings', { exact: true })).toBeVisible();
  await expect(page.getByText('Unlimited service listings', { exact: true })).toBeVisible();
  await expect(page.getByText('Most popular', { exact: true })).toHaveCount(0);
  await expect(page.locator('.pricing-offer-terms')).not.toContainText('31 December 2026');
  await expect(page.locator('.pricing-offer-terms')).toContainText('billing interval and total');
});

test('homepage scroll-linked reveal reverses and removes motion when requested', async ({
  page,
  context,
  baseURL,
}) => {
  await guestPage(page, context, baseURL);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const section = page.locator('[data-nt-reveal="services"]');
  const offset = await section.evaluate(element => element.getBoundingClientRect().top + scrollY);
  const entry = Math.max(20, offset - 780);
  const readProgress = async top => {
    await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), top);
    await expect(section).toHaveAttribute('data-nt-scroll-progress', /\d+\.\d+/);
    // The scroll-linked animation samples once per rendering frame.
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    return Number(await section.getAttribute('data-nt-scroll-progress'));
  };
  const early = await readProgress(entry);
  const later = await readProgress(entry + 400);
  expect(later).toBeGreaterThan(early);
  const reverse = await readProgress(entry);
  expect(reverse).toBeLessThan(later);
  expect(Math.abs(reverse - early)).toBeLessThan(0.05);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(section).not.toHaveAttribute('data-nt-scroll-progress', /\d+/);
  await expect(section.locator('.nt-category').first()).toBeVisible();
  await expect(page.locator('#launch-section h2')).toBeVisible();
});

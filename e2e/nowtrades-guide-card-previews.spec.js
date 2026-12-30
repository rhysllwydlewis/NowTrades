import { expect, test } from '@playwright/test';

test('guide cards show a single readable preview while retaining search and both destinations', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/guides');
  const card = page.locator('#guides-grid .guide-card').filter({
    has: page.getByRole('heading', { name: 'How to choose a tradesperson', exact: true }),
  });
  const description =
    'Compare written quotes, check relevant qualifications and agree exactly what is included before work starts.';
  await expect(card).toBeVisible();
  await expect(card.locator('p')).toHaveCount(1);
  await expect(card.locator('p')).toHaveText(description);
  await expect(card).not.toContainText('#suppliers');
  await expect(card).not.toContainText('Beginner');
  await expect(
    card.getByRole('link', { name: 'Read guide: How to choose a tradesperson' })
  ).toHaveAttribute('href', '/articles/choosing-a-tradesperson');
  const directory = card.getByRole('link', { name: 'Find tradespeople' });
  await expect(directory).toHaveAttribute('href', '/suppliers');
  // Hidden discovery tags still work as search terms.
  await page.getByRole('searchbox', { name: 'Search guides' }).fill('suppliers');
  await expect(card).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await page.evaluate(() => {
    const root = document.documentElement;
    root.style.setProperty(
      'font-size',
      parseFloat(getComputedStyle(root).fontSize) * 2 + 'px',
      'important'
    );
  });
  await directory.scrollIntoViewIfNeeded();
  const fits = await card.evaluate(el => {
    const preview = el.querySelector('p');
    const box = el.getBoundingClientRect();
    return (
      preview.scrollHeight <= preview.clientHeight + 1 &&
      [...el.querySelectorAll('a')].every(link => {
        const rect = link.getBoundingClientRect();
        return rect.left >= box.left && rect.right <= box.right && rect.bottom <= box.bottom;
      })
    );
  });
  expect(fits).toBe(true);
  await directory.focus();
  await expect(directory).toBeFocused();
});

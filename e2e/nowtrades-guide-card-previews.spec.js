import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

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
  await page.goto('/guides', { waitUntil: 'domcontentloaded' });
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

test.describe('signed-out guide discovery', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
  });

  test('no matches offers a keyboard reset; catalogue failure retains article links', async ({
    page,
  }) => {
    const response = await page.goto('/guides', { waitUntil: 'domcontentloaded' });
    expect(response.headers()['x-eventflow-public-sanitizer']).toBe('anonymous-v2');
    const source = await response.text();
    expect(source).toContain('guides-nojs-list');
    expect(source).not.toMatch(/Loading guides|No guides found|No matching guides/);
    const cards = page.locator('#guides-grid .guide-card');
    await expect(cards.first()).toBeVisible();
    const originalCount = await cards.count();
    const search = page.getByRole('searchbox', { name: 'Search guides' });
    const notice = page.locator('#guides-empty');
    await search.fill('zzznomatch');
    await expect(notice.getByRole('heading', { name: 'No matching guides' })).toBeVisible();
    const reset = notice.getByRole('button', { name: 'Reset filters' });
    await reset.focus();
    await reset.press('Enter');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await expect(cards).toHaveCount(originalCount);
    await expect(notice).toBeHidden();
    await page.route('**/assets/data/guides.json', route => route.abort());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(
      notice.getByRole('heading', { name: 'Guide search is unavailable' })
    ).toBeVisible();
    await expect(notice.getByRole('button')).toHaveCount(0);
    await expect(page.locator('#guides-nojs-list a').first()).toBeVisible();
    await search.fill('suppliers');
    await expect(notice).toHaveText('Guide search is unavailable');
  });

  for (const width of [320, 1440]) {
    test(`tool link has readable contrast and opens its own destination at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/guides', { waitUntil: 'domcontentloaded' });
      const tool = page
        .locator('#guides-grid')
        .getByRole('link', { name: 'Find tradespeople', exact: true })
        .first();
      await expect(tool).toBeVisible();
      const contrast = () =>
        tool.evaluate(el => {
          const luminance = color => {
            const nums = color.match(/[\d.]+/g).map(Number);
            if (nums.length > 3 && nums[3] !== 1) return null;
            const [r, g, b] = nums
              .map(n => n / 255)
              .map(n => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const style = getComputedStyle(el);
          const a = luminance(style.color);
          const b = luminance(style.backgroundColor);
          return a === null || b === null ? 0 : (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      expect(await contrast()).toBeGreaterThanOrEqual(4.5);
      await tool.hover();
      await expect.poll(contrast).toBeGreaterThanOrEqual(4.5);
      await tool.click();
      await expect(page).toHaveURL(/\/suppliers(?:[/?#]|$)/);
    });
  }
});

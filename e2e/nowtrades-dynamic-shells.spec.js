import { test, expect } from '@playwright/test';

for (const shell of ['category', 'discussion', 'member']) {
  for (const extension of ['', '.html']) {
    test(`bare community ${shell}${extension} links to the real community landing`, async ({
      page,
      request,
    }) => {
      const path = `/community-${shell}${extension}`;
      const redirect = await request.get(path, { maxRedirects: 0 });
      expect(redirect.status()).toBe(301);
      expect(redirect.headers().location).toBe('/community');
      await page.goto(path);
      await expect(page).toHaveURL(/\/community$/);
      await expect(
        page.getByRole('heading', { name: 'NowTrades Community', exact: true })
      ).toBeVisible();
    });
  }
}

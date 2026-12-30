import { expect, test } from '@playwright/test';

for (const width of [320, 390]) {
  test(`Ask Jade leaves Subscribe accessible at ${width}px and enlarged text`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    const chatRequests = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (
        /chat|jadeassist/i.test(url.pathname) &&
        ['xhr', 'fetch'].includes(route.request().resourceType())
      ) {
        chatRequests.push(url.pathname);
      }
      if (url.origin !== new URL(baseURL).origin) {
        return route.abort();
      }
      if (url.pathname.startsWith('/api/')) {
        return route.fulfill({ json: {} });
      }
      return route.continue();
    });
    await page.goto('/contact.html');
    const floating = page.locator('.jade-avatar-button');
    const inline = page.getByRole('button', { name: 'Ask Jade', exact: true });
    const subscribe = page.getByRole('button', { name: 'Subscribe', exact: true });
    await expect(floating).toBeVisible({ timeout: 10000 });
    await expect(inline).toBeHidden();
    await expect(page.locator('.jade-teaser')).toBeVisible();
    await page.evaluate(() =>
      document.documentElement.style.setProperty('font-size', '200%', 'important')
    );
    await expect(inline).toBeVisible();
    await expect(floating).toBeHidden();
    await expect(page.locator('.jade-teaser')).toHaveCount(0);
    expect(
      await page.evaluate(() => localStorage.getItem('jadeassist-teaser-dismissed'))
    ).toBeNull();
    expect(
      await inline.evaluate(el => el.nextElementSibling?.classList.contains('nt-site-newsletter'))
    ).toBe(true);
    // Align the newsletter with the fixed launcher's original lower-left hit area.
    expect(
      await subscribe.evaluate(button => {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        const r = button.getBoundingClientRect();
        const y = window.innerHeight - rem * 5.45;
        window.scrollBy({ top: r.top + r.height / 2 - y, behavior: 'instant' });
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          Math.max(box.left + 2, rem * 2),
          box.top + box.height / 2
        );
        return button.contains(hit);
      })
    ).toBe(true);
    await subscribe.scrollIntoViewIfNeeded();
    await subscribe.click({ trial: true });

    for (const method of ['Escape', 'Close']) {
      await inline.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Chat', exact: true })).toBeVisible();
      await expect(inline).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('textbox', { name: 'Message input' })).toBeFocused();
      if (method === 'Escape') {
        await page.keyboard.press('Escape');
      } else {
        await page.getByRole('button', { name: 'Close chat', exact: true }).click();
      }
      await expect(inline).toBeFocused();
      await expect(inline).toHaveAttribute('aria-expanded', 'false');
    }
    await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
    await expect(floating).toBeVisible();
    await expect(inline).toBeHidden();
    expect(chatRequests).toEqual([]);
  });
}

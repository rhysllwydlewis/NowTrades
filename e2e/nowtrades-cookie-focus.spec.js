import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const origin = 'https://cookie-focus-fixture.test';
const cookieScript = readFileSync('public/assets/js/cookie-consent.js', 'utf8');
const components = readFileSync('public/assets/css/components.css', 'utf8');
const shell = `<!doctype html><html lang="en-GB"><head><title>Cookie focus fixture</title>
<link rel="stylesheet" href="/components.css">
<style>.cookie-consent-banner { transition-delay: 320ms !important; }
/* Production keyboard-nav injects this after the initial styles. */
[tabindex="-1"]:focus { position: relative; }
@media (prefers-reduced-motion: reduce) {
  .cookie-consent-banner { transition: none !important; }
}</style>
<script src="/cookies.js" defer></script></head>
<body><a class="ef-skip-link" href="#main">Skip to main content</a>
<button id="existing-control">Continue reading</button><main id="main" tabindex="-1"></main>
</body></html>`;

async function openFixture(page) {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      return route.abort();
    }
    const responses = {
      '/': { contentType: 'text/html', body: shell },
      '/components.css': { contentType: 'text/css', body: components },
      '/cookies.js': { contentType: 'application/javascript', body: cookieScript },
    };
    return route.fulfill(responses[url.pathname] || { status: 404 });
  });
  await page.goto(origin);
}

test('cookie banner receives focus only once the delayed reveal is rendered', async ({ page }) => {
  await openFixture(page);
  const dialog = page.getByRole('dialog', { name: 'Cookie consent' });
  await expect(dialog).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('link', { name: 'Privacy Policy' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('link', { name: 'Cookie Policy' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Accept all cookies' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    dialog.getByRole('button', { name: 'Reject all non-essential cookies' })
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(dialog).toHaveCount(0);
});

test('pending cookie reveal does not steal focus from existing keyboard interaction', async ({
  page,
}) => {
  await openFixture(page);
  const control = page.getByRole('button', { name: 'Continue reading' });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(control).toBeFocused();
  const dialog = page.getByRole('dialog', { name: 'Cookie consent' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(control).toBeFocused();
});

test('cookie banner can be operated without a reveal transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixture(page);
  const dialog = page.getByRole('dialog', { name: 'Cookie consent' });
  await expect(dialog).toBeFocused();
});

test('mobile banner is compact with equally prominent consent choices', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixture(page);
  const dialog = page.getByRole('dialog', { name: 'Cookie consent' });
  await expect(dialog).toBeVisible();
  const accept = dialog.getByRole('button', { name: 'Accept all cookies' });
  const reject = dialog.getByRole('button', { name: 'Reject all non-essential cookies' });
  const style = locator =>
    locator.evaluate(button => {
      const css = getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      return {
        background: css.backgroundColor,
        color: css.color,
        border: css.borderColor,
        weight: css.fontWeight,
        width: Math.round(rect.width),
        height: rect.height,
      };
    });
  expect(await style(accept)).toEqual(await style(reject));
  const box = await dialog.boundingBox();
  expect(box.height).toBeLessThanOrEqual(260);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  await expect(dialog).toHaveCSS('position', 'fixed');
  expect((await accept.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(dialog.getByRole('link', { name: 'Privacy Policy' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Cookie Policy' })).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Manage preferences for cookies' })
  ).toBeVisible();
  await expect(dialog).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await reject.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(dialog).toHaveCount(0);
});

test('preferences remain a separate choice with optional categories off by default', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixture(page);
  const dialog = page.getByRole('dialog', { name: 'Cookie consent' });
  await expect(dialog).toBeFocused();
  const box = await dialog.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(568);
  await dialog.getByRole('button', { name: 'Manage preferences for cookies' }).click();
  const preferences = page.getByRole('dialog', { name: 'Cookie Preferences' });
  await expect(preferences).toBeVisible();
  const functional = preferences.locator('#cookie-pref-functional');
  const analytics = preferences.locator('#cookie-pref-analytics');
  const marketing = preferences.locator('#cookie-pref-marketing');
  await expect(functional).not.toBeChecked();
  await expect(analytics).not.toBeChecked();
  await expect(marketing).not.toBeChecked();
  await preferences.locator('label[aria-label="Toggle analytics cookies"]').click();
  await expect(analytics).toBeChecked();
  await preferences.getByRole('button', { name: 'Save Preferences' }).click();
  await expect(preferences).toBeHidden();
  await page.reload();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.CookieConsent.getConsent()))
    .toEqual({
      essential: true,
      functional: false,
      analytics: true,
      marketing: false,
    });
});

test('enlarged mobile consent text reflows without clipping either choice', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixture(page);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const dialog = page.getByRole('dialog', { name: 'Cookie consent' });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('enlarged-cookie-banner.png') });
  const box = await dialog.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(568);

  async function measure(button) {
    return button.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = Array.from(range.getClientRects());
      const css = getComputedStyle(el);
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        background: css.backgroundColor,
        color: css.color,
        fits: text.every(part => part.left >= rect.left && part.right <= rect.right),
      };
    });
  }

  const accept = dialog.getByRole('button', { name: 'Accept all cookies' });
  const reject = dialog.getByRole('button', { name: 'Reject all non-essential cookies' });
  const acceptance = await measure(accept);
  expect(acceptance.fits).toBe(true);
  expect(acceptance.height).toBeGreaterThanOrEqual(44);
  expect(await measure(reject)).toEqual(acceptance);
  const manage = dialog.getByRole('button', { name: 'Manage preferences for cookies' });
  expect((await measure(manage)).fits).toBe(true);
  await manage.click();
  const preferences = page.getByRole('dialog', { name: 'Cookie Preferences' });
  const save = preferences.getByRole('button', { name: 'Save Preferences' });
  await expect(preferences).toBeVisible();
  expect((await measure(save)).fits).toBe(true);
  expect((await measure(preferences.getByRole('button', { name: 'Accept All' }))).fits).toBe(true);
  await expect(preferences.locator('#cookie-pref-analytics')).not.toBeChecked();
  await save.click();
  await expect(preferences).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => window.CookieConsent.getConsent()))
    .toEqual({
      essential: true,
      functional: false,
      analytics: false,
      marketing: false,
    });
});

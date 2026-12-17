import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const origin = 'https://cookie-focus-fixture.test';
const cookieScript = readFileSync('public/assets/js/cookie-consent.js', 'utf8');
const components = readFileSync('public/assets/css/components.css', 'utf8');
const shell = `<!doctype html><html lang="en-GB"><head><title>Cookie focus fixture</title>
<link rel="stylesheet" href="/components.css">
<style>.cookie-consent-banner { transition-delay: 320ms !important; }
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
  await expect(dialog.getByRole('button', { name: 'Accept all cookies' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Reject non-essential cookies' })).toBeFocused();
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
  await expect(dialog.getByRole('button', { name: 'Accept all cookies' })).toBeFocused();
});

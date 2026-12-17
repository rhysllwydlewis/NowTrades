import { expect, test } from '@playwright/test';

test('Contact keeps the draft, blocks a missing widget and retries real verification in place', async ({ page, context, baseURL }) => {
  const local = new URL(baseURL).origin;
  let contactPosts = 0;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== local) return route.abort();
    if (url.pathname === '/assets/js/vendor/altcha-widget.js' && !url.searchParams.has('contact-retry')) return route.abort();
    if (url.pathname === '/api/v1/contact' && route.request().method() === 'POST') {
      contactPosts += 1;
      return route.abort();
    }
    return route.continue();
  });

  await page.clock.install();
  await page.goto('/contact?subject=Data%20rights%20request');
  await expect(page.getByLabel('Subject')).toHaveValue('Data rights request');
  const message = page.getByLabel('Message', { exact: true });
  await message.fill('Please send me the information you hold about my test account.');
  await page.getByLabel('Your name', { exact: true }).fill('Synthetic Contact');
  await page.getByLabel('Email', { exact: true }).fill('contact-outage@example.test');
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(send).toBeDisabled();
  await expect(page.getByText('Loading verification…', { exact: true })).toBeVisible();
  await page.clock.fastForward(15001);
  await expect(page.getByText('Verification is unavailable.', { exact: false })).toBeVisible();
  const retry = page.getByRole('button', { name: 'Retry verification', exact: true });
  await expect(retry).toBeVisible();
  await expect(send).toBeDisabled();
  expect(contactPosts).toBe(0);
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Verification is ready/i)).toBeVisible();
  await expect(retry).toBeHidden();
  await expect(send).toBeEnabled();
  await expect(message).toHaveValue('Please send me the information you hold about my test account.');
  await expect(page.getByLabel('Subject')).toHaveValue('Data rights request');
  const verification = page.getByRole('checkbox', { name: /not a robot/i });
  await expect(verification).toBeVisible();
  await expect(verification).not.toBeChecked();
  await send.click();
  await expect(message).toHaveValue('Please send me the information you hold about my test account.');
  expect(contactPosts).toBe(0);
});

import { test, expect } from '@playwright/test';

test.describe('Public password recovery feedback', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
  });

  for (const { status, message } of [
    { status: 429, message: 'Too many reset requests.' },
    { status: 503, message: 'We could not request a reset link.' },
  ]) {
    test(`retry remains available when the reset request returns ${status}`, async ({ page }) => {
      await page.route('**/api/v1/auth/forgot', route => route.fulfill({ status, json: {} }));
      await page.goto('/forgot-password');

      const email = page.locator('#forgot-form').getByLabel('Email address', { exact: true });
      await email.fill('fixtures@example.invalid');
      const button = page.getByRole('button', { name: 'Send reset link' });
      await button.click();

      await expect(page.locator('#forgot-status')).toContainText(message);
      await expect(page.locator('#forgot-success')).toBeHidden();
      await expect(email).toHaveValue('fixtures@example.invalid');
      await expect(button).toBeEnabled();
      await expect(button).not.toHaveAttribute('aria-busy', 'true');
    });
  }

  test('an invalid link offers a direct way to restart recovery', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(page.locator('#token-message')).toContainText('Invalid reset link');
    await expect(page.getByRole('link', { name: 'Request a new reset link' })).toHaveAttribute(
      'href',
      '/forgot-password'
    );
    await expect(page.locator('#reset-form')).toBeHidden();
  });

  test('matching feedback stays current when either password changes', async ({ page }) => {
    await page.route('**/api/auth/validate-reset-token', route => route.fulfill({ json: { ok: true } }));
    await page.goto('/reset-password?token=fixture-value');
    const password = page.getByLabel('New password', { exact: true });
    const confirmation = page.getByLabel('Confirm new password', { exact: true });
    const mismatch = page.getByText('Passwords do not match', { exact: true });

    await password.fill('FixtureRecovery42!safe');
    await confirmation.fill('FixtureRecovery43!safe');
    await expect(mismatch).toBeVisible();
    await password.fill('FixtureRecovery43!safe');
    await expect(mismatch).toBeHidden();
    await password.fill('FixtureRecovery44!safe');
    await expect(mismatch).toBeVisible();
    await confirmation.clear();
    await expect(mismatch).toBeHidden();
  });
});

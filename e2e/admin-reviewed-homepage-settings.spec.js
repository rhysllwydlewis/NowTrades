import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

test('a conflicting homepage save keeps the actual editor draft and sends the reviewed settings', async ({
  page,
}) => {
  const root = path.join(__dirname, '../public');
  const html = fs.readFileSync(path.join(root, 'admin-homepage.html'), 'utf8');
  const reviewed = {
    mediaLibrary: { mode: 'uploads', mediaTypes: { photos: true, videos: false } },
    collageWidget: { enabled: true, intervalSeconds: 15 },
  };
  let put;
  await page.route('**/*', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: html
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<link\b[^>]*>/gi, ''),
      });
    if (!pathname.startsWith('/api/')) return route.abort();
    if (route.request().method() === 'PUT') {
      put = { path: pathname, ...route.request().postDataJSON() };
      return route.fulfill({
        status: 409,
        json: { error: 'Another editor changed this setting. Your draft has been kept.' },
      });
    }
    if (pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: { role: 'admin' } } });
    if (pathname.endsWith('/csrf-token')) return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (pathname.endsWith('/manager'))
      return route.fulfill({
        json: { manager: { activeVersion: 'v1', versions: { v1: { settings: reviewed } } } },
      });
    return route.fulfill({ json: {} });
  });
  await page.goto('http://homepage.test/');
  await page.addScriptTag({
    content: fs.readFileSync(path.join(root, 'assets/js/pages/admin-homepage-rebuild.js'), 'utf8'),
  });
  await expect(page.locator('#heroSourceMode')).toHaveValue('uploads');
  await page.selectOption('#heroSourceMode', 'selected_pexels');
  await page
    .locator('#heroSettingsForm')
    .evaluate(form => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })));
  await expect(page.locator('#homepageStatus')).toContainText('Your draft has been kept');
  await expect(page.locator('#heroSourceMode')).toHaveValue('selected_pexels');
  expect(put.path).toBe('/api/v1/admin/homepage/manager/version/v1');
  expect(put.reviewedSettings).toEqual(reviewed);
  expect(put.settings.mediaLibrary.mode).toBe('selected_pexels');
});

test('a pending homepage save uses the original version and review even after switching versions', async ({
  page,
}) => {
  const root = path.join(__dirname, '../public');
  const html = fs.readFileSync(path.join(root, 'admin-homepage.html'), 'utf8');
  const v1 = {
    mediaLibrary: { mode: 'uploads', mediaTypes: { photos: true, videos: false } },
    collageWidget: { enabled: true, intervalSeconds: 15 },
  };
  const v2 = {
    mediaLibrary: { mode: 'selected_with_fallback', mediaTypes: { photos: true, videos: true } },
    collageWidget: { enabled: false, intervalSeconds: 21 },
  };
  let put;
  let signalToken;
  const tokenRequested = new Promise(resolve => {
    signalToken = resolve;
  });
  let releaseToken;
  const tokenGate = new Promise(resolve => {
    releaseToken = resolve;
  });
  await page.route('**/*', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: html
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<link\b[^>]*>/gi, ''),
      });
    }
    if (!pathname.startsWith('/api/')) return route.abort();
    if (route.request().method() === 'PUT') {
      put = { path: pathname, ...route.request().postDataJSON() };
      return route.fulfill({ status: 409, json: { error: 'Review the original draft.' } });
    }
    if (pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: { role: 'admin' } } });
    if (pathname.endsWith('/csrf-token')) {
      signalToken();
      await tokenGate;
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    }
    if (pathname.endsWith('/manager')) {
      return route.fulfill({
        json: {
          manager: {
            activeVersion: 'v1',
            versions: { v1: { settings: v1 }, v2: { settings: v2 } },
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('http://homepage.test/');
  await page.addScriptTag({
    content: fs.readFileSync(path.join(root, 'assets/js/pages/admin-homepage-rebuild.js'), 'utf8'),
  });
  await expect(page.locator('#heroSourceMode')).toHaveValue('uploads');
  await page.selectOption('#heroSourceMode', 'selected_pexels');
  await page
    .locator('#heroSettingsForm')
    .evaluate(form => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })));
  await tokenRequested;
  try {
    await page.locator('[data-select-version="v2"]').click();
    await expect(page.locator('#heroSourceMode')).toHaveValue('selected_with_fallback');
  } finally {
    releaseToken();
  }
  await expect.poll(() => put?.path).toBe('/api/v1/admin/homepage/manager/version/v1');
  expect(put.reviewedSettings).toEqual(v1);
  expect(put.settings.mediaLibrary.mode).toBe('selected_pexels');
  await expect(page.locator('#heroSourceMode')).toHaveValue('selected_with_fallback');
});

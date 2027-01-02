import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';

const origin = 'https://media-dialog.test';
const photo = {
  id: 123,
  alt: 'Fixture trade photo',
  photographer: 'Fixture photographer',
  width: 800,
  height: 500,
  src: { medium: origin + '/fixture.svg', large: origin + '/fixture.svg' },
  url: origin + '/fixture.svg',
};
const image =
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="gray"/></svg>';
const scripts = [
  '/assets/js/utils/admin-media-dialog.js',
  '/assets/js/pages/admin-media-init.js',
  '/assets/js/pages/admin-media-upload-library.js',
];

async function mount(page) {
  let writes = 0;
  await page.addInitScript(() => {
    window.AdminShared = {
      escapeHtml(value) {
        const div = document.createElement('div');
        div.textContent = value;
        return div.innerHTML;
      },
      api: async path => {
        const response = await fetch(path);
        if (!response.ok) throw new Error('Fixture unavailable');
        return response.json();
      },
      showToast: () => {},
    };
  });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') {
      writes++;
      return route.abort();
    }
    const path = url.pathname;
    if (path === '/admin-media')
      return route.fulfill({ path: 'public/admin-media.html', contentType: 'text/html' });
    if (scripts.includes(path) || (path.endsWith('.css') && existsSync('public' + path)))
      return route.fulfill({ path: 'public' + path });
    if (path.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (path === '/fixture.svg')
      return route.fulfill({ body: image, contentType: 'image/svg+xml' });
    if (path.endsWith('/status')) return route.fulfill({ json: { configured: true } });
    if (path.endsWith('/categories')) return route.fulfill({ json: { categories: [] } });
    if (path.endsWith('/curated'))
      return route.fulfill({ json: { photos: [photo], page: 1, totalResults: 1 } });
    if (path.endsWith('/media-library')) return route.fulfill({ json: { versions: {} } });
    if (path.endsWith('/collage-media'))
      return route.fulfill({
        json: {
          media: [
            { filename: 'fixture.svg', url: origin + '/fixture.svg', type: 'photo', size: 100 },
          ],
        },
      });
    if (path.endsWith('/manager'))
      return route.fulfill({ json: { manager: { versions: { v1: { settings: {} } } } } });
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-media');
  await expect(page.locator('[data-action="view"]')).toBeVisible();
  await expect(page.locator('[data-assign-upload]')).toBeVisible();
  return () => writes;
}
for (const width of [320, 390, 768, 1440]) {
  test(`stock preview and assignment keep keyboard focus and return their trigger at ${width}px`, async ({
    page,
  }) => {
    const writes = await mount(page);
    await page.setViewportSize({ width, height: 844 });
    const view = page.locator('[data-action="view"]');
    const assign = page.locator('[data-action="assign"]');
    await view.focus();
    await page.keyboard.press('Enter');
    const preview = page.getByRole('dialog', { name: 'Media preview' });
    await expect(preview).toBeVisible();
    await expect(page.locator('#modalClose')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#modalUseHomepage')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#modalClose')).toBeFocused();
    await page.locator('#searchInput').evaluate(el => el.focus());
    await expect(page.locator('#modalClose')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await expect(view).toBeFocused();
    await view.click();
    await page.locator('#modalUseHomepage').click();
    const dialog = page.getByRole('dialog', { name: 'Use on homepage' });
    await expect(dialog).toBeVisible();
    await expect(preview).toBeHidden();
    await expect(page.locator('#assignmentClose')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#assignmentSave')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#assignmentClose')).toBeFocused();
    const rect = await dialog.boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1);
    await page.locator('#assignmentCancel').click();
    await expect(dialog).toBeHidden();
    await expect(view).toBeFocused();
    await assign.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(assign).toBeFocused();
    expect(writes()).toBe(0);
  });
}
test('uploaded assignment traps focus, Escape closes and a repeated opening restores the original button', async ({
  page,
}) => {
  const writes = await mount(page);
  await page.setViewportSize({ width: 320, height: 844 });
  const trigger = page.locator('[data-assign-upload]');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Assign uploaded media' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#uploadedAssignmentCancel')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#uploadedAssignmentSave')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#uploadedAssignmentVersion')).toBeFocused();
  await page.locator('#searchInput').evaluate(el => el.focus());
  await expect(page.locator('#uploadedAssignmentCancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.locator('#uploadedAssignmentCancel').click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(writes()).toBe(0);
});

test('persistent media dialogs remain operable at enlarged text on a narrow screen', async ({
  page,
}) => {
  const writes = await mount(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const view = page.locator('[data-action="view"]');
  await view.focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('dialog', { name: 'Media preview' });
  await expect(preview).toBeVisible();
  expect(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.locator('#modalUseHomepage').focus();
  await expect(page.locator('#modalUseHomepage')).toBeFocused();
  await page.keyboard.press('Enter');
  const assignment = page.getByRole('dialog', { name: 'Use on homepage' });
  await expect(assignment).toBeVisible();
  expect(await assignment.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.locator('#assignmentCancel').focus();
  await page.keyboard.press('Enter');
  await expect(view).toBeFocused();
  const uploaded = page.locator('[data-assign-upload]');
  await uploaded.focus();
  await page.keyboard.press('Enter');
  const uploadDialog = page.getByRole('dialog', { name: 'Assign uploaded media' });
  await expect(uploadDialog).toBeVisible();
  expect(await uploadDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.keyboard.press('Escape');
  await expect(uploaded).toBeFocused();
  expect(writes()).toBe(0);
});

test('archive refuses a missing shared confirmation and retains the existing cancellable dialog contract', async ({
  page,
}) => {
  const writes = await mount(page);
  const dialogs = [];
  page.on('dialog', async dialog => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });
  const archive = page.locator('[data-delete-upload]');
  await archive.click();
  await expect(page.locator('#uploadedMediaStatus')).toContainText(
    'Archive confirmation unavailable'
  );
  await expect(page.locator('#uploadedMediaStatus')).toHaveClass(/is-error/);
  await expect(archive).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(writes()).toBe(0);
  await page.evaluate(() => {
    window.fixtureConfirmation = null;
    window.AdminShared.showConfirmModal = async options => {
      window.fixtureConfirmation = options;
      return false; // Observe the existing modal contract, never archive the fixture.
    };
  });
  await archive.click();
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfirmation))
    .toEqual({
      title: 'Archive uploaded media',
      message: 'Remove this upload from the library? The stored file will be retained.',
      confirmText: 'Archive',
    });
  await expect(archive).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(writes()).toBe(0);
});

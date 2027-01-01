import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('the uploaded-media card retains an in-use file on conflict and removes a confirmed archived entry', async ({
  page,
}) => {
  const file = 'fixture.png';
  let archive = false,
    accepted = false,
    writes = 0;
  const root = path.join(__dirname, '../public');
  const html = fs
    .readFileSync(path.join(root, 'admin-media.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, '');
  await page.route('**/*', async route => {
    const key = new URL(route.request().url()).pathname;
    if (key === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (key.endsWith('/csrf-token')) return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (key.endsWith('/manager'))
      return route.fulfill({ json: { manager: { versions: { v1: { settings: {} } } } } });
    if (key.endsWith('/collage-media'))
      return route.fulfill({
        json: {
          media: archive
            ? []
            : [
                {
                  filename: file,
                  url: '/uploads/homepage-collage/' + file,
                  type: 'photo',
                  size: 2,
                },
              ],
        },
      });
    if (route.request().method() === 'DELETE') {
      writes++;
      if (accepted) archive = true;
      return route.fulfill(
        accepted
          ? { json: { success: true, archived: true, filename: file } }
          : { status: 409, json: { error: 'This upload is in use.' } }
      );
    }
    return route.abort();
  });
  await page.goto('http://media.test/');
  // The overview mount normally adds this before its sibling library script.
  await page.evaluate(() => {
    if (!document.querySelector('#adminManagementOverview')) {
      const panel = document.createElement('div');
      panel.id = 'adminManagementOverview';
      document.querySelector('#photoGrid').parentElement.prepend(panel);
    }
  });
  await page.addScriptTag({
    content: fs.readFileSync(path.join(root, 'assets/js/utils/admin-media-dialog.js'), 'utf8'),
  });
  await page.addScriptTag({
    content: fs.readFileSync(
      path.join(root, 'assets/js/pages/admin-media-upload-library.js'),
      'utf8'
    ),
  });
  page.on('dialog', async d => {
    expect(d.message()).toContain('stored file will be retained');
    await d.accept();
  });
  const button = page.getByRole('button', { name: 'Archive', exact: true });
  await button.click();
  await expect(page.locator('#uploadedMediaStatus')).toHaveText('This upload is in use.');
  await expect(button).toBeVisible();
  accepted = true;
  await button.click();
  await expect(button).toHaveCount(0);
  expect(writes).toBe(2);
});

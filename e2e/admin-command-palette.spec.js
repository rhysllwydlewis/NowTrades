import { expect, test } from '@playwright/test';

const origin = 'https://admin-command-fixture.test';
const html = `<!doctype html><html lang="en-GB"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Admin commands fixture</title>
<link rel="stylesheet" href="/assets/css/admin-enhanced.css"><script src="/assets/js/admin-shared.js" defer></script></head>
<body style="min-height:100vh; margin:0; padding:8px"><h1>Fixture dashboard</h1>
<button id="opener" type="button">Command opener</button><br>
<label for="draft">Draft</label><input id="draft" value="Unsaved fixture draft"><br>
<label for="status">Status</label><select id="status"><option>Pending</option><option>Reviewed</option><option>Suspended</option></select><br>
<a href="/fixture-link">Fixture link</a><div id="editor" contenteditable="true" aria-label="Editable note" role="textbox">Editable note</div>
<button id="dialog-opener" type="button">Open another dialog</button><dialog id="other-dialog"><button type="button">Dialog control</button></dialog>
<div id="blank" style="height:160px">Blank page area</div></body></html>`;

async function fixture(page) {
  const writes = [];
  const navigations = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (['/assets/js/admin-shared.js', '/assets/css/admin-enhanced.css'].includes(url.pathname))
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.startsWith('/api/')) {
      if (request.method() !== 'GET') writes.push(url.pathname);
      return route.fulfill({ json: { ok: true, csrfToken: 'fixture', counts: {} } });
    }
    if (request.resourceType() === 'document') {
      navigations.push(url.pathname);
      return route.fulfill({ contentType: 'text/html', body: html });
    }
    return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(() => {
    document
      .getElementById('opener')
      .addEventListener('click', () => window.AdminShared.openCommandPalette());
    document
      .getElementById('dialog-opener')
      .addEventListener('click', () => document.getElementById('other-dialog').showModal());
  });
  return { writes, navigations };
}

for (const [width, text] of [
  [320, 100],
  [390, 100],
  [768, 100],
  [1440, 100],
  [320, 200],
]) {
  test(`command palette filters, traps focus and returns to opener at ${width}px ${text}% text`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const { writes, navigations } = await fixture(page);
    await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    const opener = page.getByRole('button', { name: 'Command opener' });
    await opener.click();
    const palette = page.getByRole('dialog', { name: 'Commands' });
    const search = palette.getByRole('searchbox', { name: 'Search commands' });
    await expect(search).toBeFocused();
    const bounds = await palette.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
    expect(await palette.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const close = palette.getByRole('button', { name: 'Close commands' });
    expect((await close.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await search.fill('not a command');
    await expect(palette.getByRole('status')).toHaveText('No matching commands.');
    await expect(palette.locator('.command-item:visible')).toHaveCount(0);
    await search.press('Enter');
    await expect(palette).toBeVisible();
    expect(navigations).toEqual(['/']);
    await search.fill('packages');
    await expect(palette.getByRole('button', { name: 'Services' })).toBeVisible();
    await expect(palette.locator('.command-item:visible')).toHaveCount(1);
    await search.press('ArrowDown');
    await expect(palette.getByRole('button', { name: 'Services' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(search).toHaveValue('');
    await close.click();
    await expect(opener).toBeFocused();
    await page.keyboard.press('Control+/');
    const help = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    await expect(help).toBeVisible();
    const helpBox = await help.boundingBox();
    expect(helpBox.x).toBeGreaterThanOrEqual(0);
    expect(helpBox.x + helpBox.width).toBeLessThanOrEqual(width + 1);
    expect(await help.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    expect(writes).toEqual([]);
  });
}

test('filtered Enter and arrow-selected Enter navigate only to the selected command', async ({
  page,
}) => {
  const { navigations, writes } = await fixture(page);
  const draft = page.getByRole('textbox', { name: 'Draft' });
  await draft.focus();
  await page.keyboard.press('Control+k');
  let dialog = page.getByRole('dialog', { name: 'Commands' });
  let search = dialog.getByRole('searchbox');
  await search.fill('users');
  await expect(dialog.locator('.command-item:visible')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(`${origin}/admin-users`);
  expect(navigations).toEqual(['/', '/admin-users']);
  await page.keyboard.press('Control+k');
  dialog = page.getByRole('dialog', { name: 'Commands' });
  search = dialog.getByRole('searchbox');
  await search.press('ArrowDown');
  await expect(dialog.getByRole('button', { name: 'Dashboard' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('button', { name: 'Services' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${origin}/admin-packages`);
  expect(navigations).toEqual(['/', '/admin-users', '/admin-packages']);
  expect(writes).toEqual([]);
});

test('native select type-ahead, text, buttons, links and existing dialogs keep their keys', async ({
  page,
}) => {
  const { navigations, writes } = await fixture(page);
  const select = page.getByRole('combobox', { name: 'Status' });
  await select.focus();
  await page.keyboard.press('s');
  await expect(select).toHaveValue('Suspended');
  const draft = page.getByRole('textbox', { name: 'Draft' });
  await draft.focus();
  await draft.press('End');
  await draft.press('r');
  await expect(draft).toHaveValue('Unsaved fixture draftr');
  const editor = page.getByRole('textbox', { name: 'Editable note' });
  await editor.focus();
  await editor.press('End');
  await editor.press('u');
  await expect(editor).toContainText('u');
  await page.getByRole('button', { name: 'Command opener' }).focus();
  await page.keyboard.press('r');
  await page.getByRole('link', { name: 'Fixture link' }).focus();
  await page.keyboard.press('u');
  await page.getByRole('button', { name: 'Open another dialog' }).click();
  const other = page.locator('#other-dialog');
  await expect(other).toBeVisible();
  await page.keyboard.press('u');
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Commands' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(other).toBeHidden();
  expect(navigations).toEqual(['/']);
  await page.locator('#blank').click();
  await page.keyboard.press('u');
  await expect(page).toHaveURL(`${origin}/admin-users`);
  expect(writes).toEqual([]);
});

test('help Escape restores focus and immediate reopen uses distinct accessible title IDs', async ({
  page,
}) => {
  await fixture(page);
  const draft = page.getByRole('textbox', { name: 'Draft' });
  await draft.focus();
  await page.keyboard.press('Control+/');
  const help = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
  await expect(help).toBeVisible();
  const previousTitle = await help.getAttribute('aria-labelledby');
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  await expect(draft).toBeFocused();
  await page.keyboard.press('Control+/');
  await expect(help).toBeVisible();
  expect(await help.getAttribute('aria-labelledby')).not.toBe(previousTitle);
  await help.getByRole('button', { name: 'Close keyboard shortcuts' }).click();
  await expect(draft).toBeFocused();
});

test('actual admin shell opens commands without competing with its All sections dialog', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (['/admin-settings', '/admin-search'].includes(url.pathname))
      return route.fulfill({ path: `public${url.pathname}.html`, contentType: 'text/html' });
    if (
      ['/assets/js/admin-shared.js', '/assets/js/admin-navbar.js'].includes(url.pathname) ||
      /^\/assets\/css\/[\w.-]+\.css$/.test(url.pathname)
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (!url.pathname.startsWith('/api/')) return route.abort();
    if (request.method() !== 'GET') writes.push(url.pathname);
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture-admin', name: 'Fixture admin', role: 'admin' } },
      });
    return route.fulfill({
      json: { ok: true, csrfToken: 'fixture', counts: {}, notifications: [] },
    });
  });
  await page.goto(origin + '/admin-settings');
  const allSections = page.getByRole('button', { name: 'All sections' });
  await allSections.click();
  await expect(allSections).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Commands' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(allSections).toBeFocused();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Commands' });
  await expect(palette).toBeVisible();
  const search = palette.getByRole('searchbox');
  await search.fill('search admin');
  await expect(palette.locator('.command-item:visible')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(origin + '/admin-search');
  expect(writes).toEqual([]);
});

test('composing text in command search does not navigate, move focus, or dismiss the dialog', async ({
  page,
}) => {
  const { navigations, writes } = await fixture(page);
  const draft = page.getByRole('textbox', { name: 'Draft' });
  await draft.focus();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Commands' });
  const search = dialog.getByRole('searchbox');
  await search.fill('users');

  for (const key of ['ArrowDown', 'Enter', 'Escape']) {
    await search.dispatchEvent('keydown', {
      key,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    await expect(dialog).toBeVisible();
    await expect(search).toBeFocused();
    expect(navigations).toEqual(['/']);
  }
  await search.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Unsaved fixture draft');
  expect(writes).toEqual([]);
});

for (const [name, initialSelector, shortcut] of [
  ['Commands', '.command-search', 'Control+k'],
  ['Keyboard Shortcuts', '[aria-label="Close keyboard shortcuts"]', 'Control+/'],
]) {
  test(`a reentrant Escape during initial focus safely releases ${name}`, async ({ page }) => {
    const { writes, navigations } = await fixture(page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.evaluate(selector => {
      document.body.style.overflow = 'scroll';
      document.body.style.paddingRight = '7px';
      // A focus listener can synchronously dispatch Escape before activation
      // returns the release function. It must not hit an uninitialized closure.
      const listener = event => {
        if (!event.target.matches(selector)) return;
        document.removeEventListener('focusin', listener);
        event.target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          })
        );
      };
      document.addEventListener('focusin', listener);
    }, initialSelector);
    const opener = page.getByRole('button', { name: 'Command opener' });
    await opener.focus();
    await page.keyboard.press(shortcut);
    const dialog = page.getByRole('dialog', { name });
    expect(errors).toEqual([]);
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(page.locator('body')).toHaveCSS('overflow', 'scroll');
    await expect(page.locator('body')).toHaveCSS('padding-right', '7px');
    await page.keyboard.press(shortcut);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
    expect(navigations).toEqual(['/']);
  });
}

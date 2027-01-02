import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const origin = 'https://admin-modal-fixture.test';
const adminScript = readFileSync('public/assets/js/admin-shared.js', 'utf8');
const fixture = `<!doctype html><html lang="en-GB"><head><title>Admin modal fixture</title>
<script src="/admin.js" defer></script></head>
<body style="overflow: scroll; padding-right: 3px">
  <button id="approve">Approve fixture</button>
  <button id="note">Add a note</button>
  <label for="search">Search</label><input id="search">
  <div id="blank" style="height:100px">Blank area</div>
</body></html>`;

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      return route.abort();
    }
    if (url.pathname === '/admin.js') {
      return route.fulfill({ contentType: 'application/javascript', body: adminScript });
    }
    return route.fulfill(
      url.pathname === '/' ? { contentType: 'text/html', body: fixture } : { status: 404 }
    );
  });
  await page.goto(origin);
  await page.evaluate(() => {
    window.modalResults = [];
    document.getElementById('approve').addEventListener('click', () => {
      window.AdminShared.showConfirmModal({
        title: 'Confirm fixture approval',
        confirmText: 'Approve',
      }).then(result => window.modalResults.push(result));
    });
    document.getElementById('note').addEventListener('click', () => {
      window.AdminShared.showInputModal({
        title: 'Add fixture note',
        label: 'Note',
        confirmText: 'Save note',
      }).then(result => window.modalResults.push(result));
    });
  });
});

test('closed confirm and note prompts do not affect later Escape or body scroll settings', async ({
  page,
}) => {
  const approve = page.getByRole('button', { name: 'Approve fixture' });
  const search = page.getByRole('textbox', { name: 'Search' });
  await approve.click();
  const confirm = page.getByRole('dialog', { name: 'Confirm fixture approval' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(confirm.getByRole('button', { name: 'Approve' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(confirm).toHaveCount(0);
  await expect(approve).toBeFocused();

  const noteOpener = page.getByRole('button', { name: 'Add a note' });
  await noteOpener.click();
  const note = page.getByRole('dialog', { name: 'Add fixture note' });
  const field = note.getByRole('textbox');
  await expect(field).toBeFocused();
  await expect(note.getByRole('button', { name: 'Save note' })).toBeDisabled();
  await field.fill('Fixture note text');
  await page.keyboard.press('Enter');
  await expect(note).toHaveCount(0);
  await expect(noteOpener).toBeFocused();

  await search.focus();
  await page.evaluate(() => {
    document.body.style.overflow = 'auto';
    document.body.style.paddingRight = '9px';
  });
  await page.keyboard.press('Escape');
  // Prevent a transient immediate pass from hiding a previously scheduled cleanup/focus reset.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
  await expect(search).toBeFocused();
  await expect(page.locator('body')).toHaveCSS('overflow', 'auto');
  await expect(page.locator('body')).toHaveCSS('padding-right', '9px');
  expect(await page.evaluate(() => window.modalResults)).toEqual([
    false,
    { confirmed: true, value: 'Fixture note text' },
  ]);
});

test('Escape closes only the top active prompt and restores its underlying focus', async ({
  page,
}) => {
  const approve = page.getByRole('button', { name: 'Approve fixture' });
  await approve.click();
  const confirm = page.getByRole('dialog', { name: 'Confirm fixture approval' });
  const cancel = confirm.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await page.evaluate(() => {
    window.AdminShared.showInputModal({ title: 'Nested fixture input', label: 'Reason' }).then(
      result => window.modalResults.push(result)
    );
  });
  const input = page.getByRole('dialog', { name: 'Nested fixture input' });
  await expect(input.getByRole('textbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(confirm).toBeVisible();
  await expect(cancel).toBeFocused();
  await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(approve).toBeFocused();
  await expect(page.locator('body')).toHaveCSS('overflow', 'scroll');
  await approve.click();
  await confirm.getByRole('button', { name: 'Approve' }).click();
  await expect(confirm).toHaveCount(0);
  expect(await page.evaluate(() => window.modalResults)).toEqual([
    { confirmed: false, value: null },
    false,
    true,
  ]);
});

test('admin shortcuts still open help, respect form focus, and navigate away from controls', async ({
  page,
}) => {
  await page.keyboard.press('Control+/');
  await expect(page.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeHidden();

  const search = page.getByRole('textbox', { name: 'Search' });
  await search.focus();
  await page.keyboard.press('u');
  await expect(search).toHaveValue('u');
  await expect(page).toHaveURL(`${origin}/`);

  await page.getByRole('button', { name: 'Approve fixture' }).click();
  await expect(page.getByRole('dialog', { name: 'Confirm fixture approval' })).toBeVisible();
  await page.keyboard.press('u');
  await expect(page).toHaveURL(`${origin}/`);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Approve fixture' })).toBeFocused();
  await page.keyboard.press('u');
  await expect(page).toHaveURL(`${origin}/`);
  // Bare-letter navigation belongs only to the page, not focused controls.
  await page.locator('#blank').click();
  await page.keyboard.press('u');
  await expect(page).toHaveURL(`${origin}/admin-users`);
});

test('cancel and reopen in the same turn exposes only the new confirmation', async ({ page }) => {
  const transition = await page.evaluate(() => {
    const opener = document.getElementById('approve');
    opener.focus();
    opener.click();
    const closing = document.querySelector('.admin-modal-overlay');
    const cancel = closing.querySelector('.admin-modal-cancel');
    cancel.click();
    const focusedAfterClose = document.activeElement === opener;
    opener.click();
    const open = Array.from(document.querySelectorAll('.admin-modal-overlay')).find(
      modal => modal !== closing
    );
    return {
      oldStillAnimating: closing.isConnected,
      oldAriaHidden: closing.getAttribute('aria-hidden'),
      oldAriaModal: closing.getAttribute('aria-modal'),
      oldInert: closing.inert,
      oldPointerEvents: closing.style.pointerEvents,
      focusedAfterClose,
      newPromptFocused: open.contains(document.activeElement),
      distinctLabels:
        closing.getAttribute('aria-labelledby') !== open.getAttribute('aria-labelledby'),
    };
  });

  expect(transition).toEqual({
    oldStillAnimating: true,
    oldAriaHidden: 'true',
    oldAriaModal: null,
    oldInert: true,
    oldPointerEvents: 'none',
    focusedAfterClose: true,
    newPromptFocused: true,
    distinctLabels: true,
  });
  const confirm = page.getByRole('dialog', { name: 'Confirm fixture approval' });
  await expect(confirm).toHaveCount(1);
  await confirm.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  expect(await page.evaluate(() => window.modalResults)).toEqual([false, true]);
});

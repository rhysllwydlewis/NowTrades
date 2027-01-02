import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

async function boxInsidePage(locator, page) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
}

async function checkDialog(page, title) {
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await expect(dialog).toBeVisible();
  await expect(cancel).toBeFocused();
  const panel = dialog.locator('.admin-modal-dialog');
  expect(await dialog.evaluate(node => node.parentElement === document.body)).toBe(true);
  await boxInsidePage(panel, page);
  await boxInsidePage(cancel, page);
  await page.keyboard.press('Shift+Tab');
  const confirm = dialog.locator('.admin-modal-confirm');
  await expect(confirm).toBeFocused();
  await boxInsidePage(confirm, page);
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await boxInsidePage(cancel, page);
  return { dialog, cancel, confirm, panel };
}

async function settingsFixture(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const actions = [];
  let lastForceRunAt = null;
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'fixture-admin', role: 'admin', verified: true, name: 'Fixture Admin' },
        },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (url.pathname.endsWith('/settings/email-automation'))
      return route.fulfill({
        json: { enabled: true, cron: '0 9 * * *', cronInvalid:false, promptTypes: {missingPackages:true,incompleteProfile:true,missingPhotos:true,uncategorized:true,packagesMissingPhotos:true}, runHistory: [],lastRun:null,lastForceRunAt },
      });
    if (url.pathname.endsWith('/action-prompts/preview'))
      return route.fulfill({
        json: {
          to: 'fixture@example.invalid',
          subject: 'Fixture preview',
          html: '<p>Example preview</p>',
          eligibility: {},
        },
      });
    if (url.pathname.endsWith('/action-prompts/run')) {
      actions.push({ id: 'send', body: route.request().postDataJSON() });
      lastForceRunAt = new Date().toISOString();
      return route.fulfill({json:{success:true,summary:{dryRun:false,force:true,scanned:0,sent:0,skippedCadence:0,errors:0,finishedAt:lastForceRunAt}}});
    }
    if (url.pathname.endsWith('/action-prompts/send-preview-to-admin')) {
      actions.push({ id: 'preview', body: route.request().postDataJSON() });
      return route.fulfill({ json: { ok: true, sentTo: 'fixture@example.invalid' } });
    }
    if (url.pathname.endsWith('/ops-assistant/generate-secret')) {
      actions.push({ id: 'generate', method: route.request().method() });
      return route.fulfill({
        json: {
          ok: true,
          secret: 'example-fixture-value-not-a-credential',
          instructions: 'Synthetic response only',
        },
      });
    }
    return route.fulfill({
      json: { ok: true, items: [], counts: {}, jobs: [], notifications: [], features: {} },
    });
  });
  await page.goto('/admin-settings#settings-automation');
  return actions;
}

for (const width of [390, 1440]) {
  test(`Settings Send Now confirmation stays in viewport and restores focus at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const actions = await settingsFixture(page, baseURL);
    const send = page.locator('#emailAutoSendNow');
    await expect(send).toBeEnabled();
    for (const block of ['start', 'end']) {
      await send.evaluate((node, placement) => node.scrollIntoView({ block: placement }), block);
      await send.click();
      const prompt = await checkDialog(page, 'Send action-prompt emails now?');
      await expect(prompt.dialog).toContainText('cannot be undone');
      if (block === 'start') await page.keyboard.press('Escape');
      else await prompt.cancel.click();
      await expect(prompt.dialog).toHaveCount(0);
      await expect(send).toBeFocused();
      expect(actions).toEqual([]);
    }
    await send.click();
    const prompt = await checkDialog(page, 'Send action-prompt emails now?');
    await prompt.confirm.click();
    await expect
      .poll(() => actions)
      .toEqual([{ id: 'send', body: { dryRun: false, confirm: true, force: true } }]);
  });
}

test('Settings email preview and secret confirmation both use cancellable body-mounted prompts and unchanged synthetic payloads', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const actions = await settingsFixture(page, baseURL);
  await page.getByRole('link', { name: 'Email preview & history', exact: true }).click();
  await page.locator('#emailPreviewSupplierInput').fill('fixture-supplier');
  await page.locator('#emailPreviewBtn').click();
  const sendPreview = page.locator('#emailPreviewSendToAdminBtn');
  await expect(sendPreview).toBeVisible();
  await sendPreview.click();
  let prompt = await checkDialog(page, 'Send preview email to your admin address?');
  await page.keyboard.press('Escape');
  await expect(sendPreview).toBeFocused();
  expect(actions).toEqual([]);
  await sendPreview.click();
  prompt = await checkDialog(page, 'Send preview email to your admin address?');
  await prompt.confirm.click();
  await expect
    .poll(() => actions)
    .toEqual([{ id: 'preview', body: { supplierUserId: 'fixture-supplier', confirm: true } }]);
  await page.getByRole('link', { name: 'Content & operations', exact: true }).click();
  const generate = page.locator('#generateOpsAssistantSecret');
  await generate.click();
  prompt = await checkDialog(page, 'Generate a new Ops Assistant secret?');
  await prompt.cancel.click();
  await expect(generate).toBeFocused();
  expect(actions).toHaveLength(1);
  await generate.click();
  prompt = await checkDialog(page, 'Generate a new Ops Assistant secret?');
  await prompt.confirm.click();
  await expect
    .poll(() => actions)
    .toEqual([
      { id: 'preview', body: { supplierUserId: 'fixture-supplier', confirm: true } },
      { id: 'generate', method: 'POST' },
    ]);
});

for (const enlarged of [false, true]) {
  test(`Shared destructive prompt scrolls internally on 320×256${enlarged ? ' at 200% text' : ''}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    const origin = 'https://admin-confirm-layout.fixture.test';
    const script = readFileSync('public/assets/js/admin-shared.js', 'utf8');
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/script.js')
        return route.fulfill({ contentType: 'application/javascript', body: script });
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><script src="/script.js" defer></script></head><body><p style="height:1000px">Fixture background</p><button id="open">Open synthetic confirmation</button><p style="height:1000px">Fixture background</p></body></html>',
      });
    });
    await page.goto(origin);
    if (enlarged) await page.addStyleTag({ content: 'html{font-size:200% !important}' });
    await page.evaluate(() => {
      document.getElementById('open').addEventListener('click', () => {
        window.AdminShared.showConfirmModal({
          title: 'Delete the synthetic listing permanently?',
          message:
            'This test fixture describes a deliberately long consequence. The selected record and associated images will be removed. The action cannot be undone. Review the selected record before proceeding. There are no real records connected to this test.',
          confirmText: 'Delete permanently',
          type: 'danger',
        }).then(value => {
          window.fixtureResult = value;
        });
      });
    });
    const opener = page.locator('#open');
    await opener.click();
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const prompt = await checkDialog(page, 'Delete the synthetic listing permanently?');
    const geometry = await prompt.panel.evaluate(node => ({
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
      height: node.clientHeight,
      scrollHeight: node.scrollHeight,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.scrollHeight).toBeGreaterThan(geometry.height);
    await prompt.panel.evaluate(node => (node.scrollTop = 0));
    await boxInsidePage(prompt.dialog.getByRole('heading'), page);
    await expect(prompt.dialog).toContainText('action cannot be undone');
    // Scroll just the internal dialog to the bottom; no page scroll.
    await prompt.panel.evaluate(node => (node.scrollTop = node.scrollHeight));
    await boxInsidePage(prompt.confirm, page);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    await page.keyboard.press('Escape');
    await expect(prompt.dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => window.fixtureResult)).toBe(false);
  });
}

test('Shared confirmation action colours have WCAG AA text contrast at rest and on hover', async ({
  page,
}) => {
  const origin = 'https://admin-confirm-contrast.fixture.test';
  const script = readFileSync('public/assets/js/admin-shared.js', 'utf8');
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/script.js') {
      return route.fulfill({ contentType: 'application/javascript', body: script });
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><script src="/script.js" defer></script></head><body><button id="fixture-opener">Open confirmation</button></body></html>',
    });
  });
  await page.goto(origin);
  const colours = [];
  for (const type of ['danger', 'warning', 'info']) {
    await page.evaluate(t => {
      document.getElementById('fixture-opener').focus();
      window.AdminShared.showConfirmModal({
        title: 'Fixture ' + t,
        confirmText: 'Confirm fixture',
        type: t,
      });
    }, type);
    const action = page.getByRole('button', { name: 'Confirm fixture' });
    const contrast = () =>
      action.evaluate(node => {
        const style = getComputedStyle(node);
        const parse = value =>
          value
            .match(/[0-9.]+/g)
            .slice(0, 3)
            .map(Number);
        const opacity = Number(style.opacity);
        const overWhite = channels =>
          channels.map(channel => opacity * channel + (1 - opacity) * 255);
        const luminance = channels =>
          channels
            .map(channel => channel / 255)
            .map(channel =>
              channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
            )
            .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
        const fg = luminance(overWhite(parse(style.color)));
        const bg = luminance(overWhite(parse(style.backgroundColor)));
        return {
          ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
          background: style.backgroundColor,
        };
      });
    // Move pointer outside dialog so the first assertion samples normal state.
    await page.mouse.move(2, 2);
    const normal = await contrast();
    expect(normal.ratio).toBeGreaterThanOrEqual(4.5);
    colours.push(normal.background);
    await action.hover();
    await expect.poll(async () => (await contrast()).ratio).toBeGreaterThanOrEqual(4.5);
    // Wait for the hover opacity transition to finish, not merely its first frame.
    await expect(action).toHaveCSS('opacity', '0.9');
    expect((await contrast()).ratio).toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press('Escape');
    await expect(action).toHaveCount(0);
  }
  expect(new Set(colours).size).toBe(3);
});

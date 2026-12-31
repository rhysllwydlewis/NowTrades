import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const publicRoot = path.resolve('public');
const readAsset = name => readFile(path.join(publicRoot, name), 'utf8');

// Exercise the same page shell, cascade and ChatView used by a signed-in
// conversation. Only the identities and message list are in-memory fixtures.
async function loadThread(page, width) {
  await page.setViewportSize({ width, height: 844 });
  await page.route('**/*', route => route.abort());
  const html = await readAsset('messenger/index.html');
  const styles = Array.from(
    html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"?]+)/g),
    match => match[1]
  );
  await page.setContent(
    html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '')
  );
  for (const file of styles) await page.addStyleTag({ content: await readAsset(file) });
  await page.addScriptTag({ content: await readAsset('messenger/js/ChatViewV4.js') });
  await page.evaluate(async () => {
    const chat = document.querySelector('[data-v4="chat-panel"]');
    chat.style.display = 'flex';
    if (innerWidth < 768) document.querySelector('[data-v4="sidebar"]').style.display = 'none';
    const thread = {
      _id: 'fixture-thread',
      participants: [
        { userId: 'customer', displayName: 'Fixture customer' },
        { userId: 'trade', displayName: 'Vale Heating and Plumbing' },
      ],
    };
    const state = {
      currentUser: { id: 'customer' },
      conversations: [thread],
      getPresence: () => ({ state: 'online' }),
      isUserBlocked: () => false,
      setMessages() {},
    };
    const view = new window.ChatViewV4('[data-v4="chat-view"]', state, {
      getMessages: async () => ({ messages: [], hasMore: false }),
    });
    window.fixtureThreadView = view;
    await view.loadConversation(thread._id);
    window.addEventListener('messenger:pin-conversation', event => {
      document.body.dataset.pinnedConversation = event.detail.id;
    });
  });
}

for (const width of [320, 390, 768, 1440]) {
  test(`conversation identity and labelled actions remain usable at ${width}px`, async ({
    page,
  }) => {
    await loadThread(page, width);
    const header = page.locator('#v4ChatHeader');
    const name = header.locator('#v4ChatHeaderName');
    const options = header.locator('summary');
    await expect(name).toHaveText('Vale Heating and Plumbing');
    const visibleName = await name.boundingBox();
    expect(visibleName.width).toBeGreaterThanOrEqual(100);
    await expect(options).toHaveAccessibleName('Conversation actions');
    await expect(header.locator('#v4PinBtn')).toBeHidden();
    await options.focus();
    await page.keyboard.press('Enter');
    const actions = header.locator('.messenger-v4__chat-actions');
    await expect(actions.getByRole('button')).toHaveCount(7);
    const rows = await actions.getByRole('button').evaluateAll(buttons =>
      buttons.map(button => {
        const { left, right, height } = button.getBoundingClientRect();
        return {
          left,
          right,
          height,
          name: button.getAttribute('aria-label'),
          label: getComputedStyle(button, '::after').content,
        };
      })
    );
    for (const { left, right, height, name, label } of rows) {
      expect(height).toBeGreaterThanOrEqual(44);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(width);
      expect(label).toContain(name);
    }
    await page.keyboard.press('Tab');
    await expect(actions.getByRole('button', { name: 'Participants', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(options).toBeFocused();
    await expect(actions).toBeHidden();
    await options.click();
    await actions.getByRole('button', { name: 'Participants', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Close participants' })).toBeFocused();
    await expect(page.locator('#v4ParticipantsList')).toContainText('Vale Heating and Plumbing');
    await page.keyboard.press('Escape');
    await expect(page.locator('#v4ParticipantsDrawer')).toBeHidden();
    await expect(options).toBeFocused();
    await options.click();
    await actions.getByRole('button', { name: 'Pin conversation' }).click();
    await expect(page.locator('body')).toHaveAttribute(
      'data-pinned-conversation',
      'fixture-thread'
    );
    await expect(actions).toBeHidden();
    await options.click();
    await page.locator('#v4Messages').click({ position: { x: 10, y: 30 } });
    await expect(actions).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
  });
}

test('unconfirmed archive keeps the thread open and confirmed pin changes relabel the action', async ({
  page,
}) => {
  await loadThread(page, 390);
  await page.addScriptTag({
    content:
      (await readAsset('messenger/js/MessengerAppV4.js')) +
      '\nwindow.fixtureApp = new MessengerAppV4();',
  });
  await page.evaluate(() => {
    const app = window.fixtureApp;
    app.currentUser = { id: 'customer' };
    app.chatView = window.fixtureThreadView;
    app.state = app.chatView.state;
    app.state.updateConversation = () => {};
    app.state.setActiveConversation = () => {};
    app._activeConversationId = 'fixture-thread';
    app.composer = { options: { conversationId: 'fixture-thread' } };
    app.api = {
      updateConversation: async (_id, values) => {
        if (values.isArchived && !window.fixtureAcceptArchive) throw new Error('Fixture offline');
        return {};
      },
    };
    app._setupEventBus();
  });
  const options = page.locator('#v4ChatHeader summary');
  const menu = page.locator('.messenger-v4__chat-actions');
  await options.click();
  await menu.getByRole('button', { name: 'Archive conversation' }).click();
  await expect(page.locator('#v4ActionError')).toHaveText(
    'Could not confirm the archive change. Try again.'
  );
  await expect(page.locator('#v4ChatHeader')).toBeVisible();
  expect(await page.evaluate(() => window.fixtureApp.composer.options.conversationId)).toBe(
    'fixture-thread'
  );
  await options.click();
  await menu.getByRole('button', { name: 'Pin conversation' }).click();
  await expect(page.locator('#v4ActionError')).toBeHidden();
  await options.click();
  await menu.getByRole('button', { name: 'Unpin conversation' }).click();
  await options.click();
  await expect(menu.getByRole('button', { name: 'Pin conversation' })).toBeVisible();
  await page.evaluate(() => {
    window.fixtureAcceptArchive = true;
  });
  await menu.getByRole('button', { name: 'Archive conversation' }).click();
  await expect(page.locator('#v4ChatHeader')).toBeHidden();
  expect(await page.evaluate(() => window.fixtureApp.composer.options.conversationId)).toBeNull();
});

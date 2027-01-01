import { expect, test } from '@playwright/test';

const conversationId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const metadataPath = '/api/v4/messenger/admin/conversations/' + conversationId;

for (const width of [320, 1440]) {
  test(`Staff conversation facts distinguish record and message times at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL).origin;
    await page.setViewportSize({ width, height: 844 });
    await page
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
    let updatedAt = '2026-12-31T12:00:00Z';
    const sentAt = '2026-12-29T08:00:00Z';
    let lastMessage = null;
    let messageAt = sentAt;
    const writes = [];
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (request.method() !== 'GET') {
        writes.push(url.pathname);
        return route.abort();
      }
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({
          json: {
            user: { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin', verified: true },
          },
        });
      if (url.pathname === metadataPath)
        return route.fulfill({
          json: {
            success: true,
            conversation: {
              _id: conversationId,
              type: 'direct',
              status: 'active',
              participants: [],
              createdAt: '2026-12-28T00:00:00Z',
              updatedAt,
              lastMessage,
            },
          },
        });
      if (url.pathname === metadataPath + '/messages')
        return route.fulfill({
          json: {
            success: true,
            messages: lastMessage
              ? [{ _id: 'fixture-message', content: 'Fixture message', createdAt: messageAt }]
              : [],
            hasMore: false,
            nextCursor: null,
          },
        });
      return route.fulfill({ json: { ok: true, items: [], counts: {} } });
    });
    const url = '/admin-messenger-view?conversation=' + conversationId;
    const field = label =>
      page.locator('.amv-meta-item').filter({
        has: page.locator('.amv-meta-label', { hasText: new RegExp('^' + label + '$') }),
      }).locator('.amv-meta-value');
    await page.goto(url);
    const [updatedLabel, sentLabel] = await page.evaluate(
      values =>
        values.map(value =>
          new Date(value).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })
        ),
      [updatedAt, sentAt]
    );
    await expect(field('Last message')).toHaveText('—');
    await expect(field('Updated')).toHaveText(updatedLabel);
    await expect(page.locator('#messagesList')).toContainText('No messages in this conversation');
    lastMessage = { sentAt };
    await page.reload();
    await expect(field('Last message')).toHaveText(sentLabel);
    await expect(field('Updated')).toHaveText(updatedLabel);
    await expect(page.locator('#messagesList')).toContainText('Fixture message');
    lastMessage = { sentAt: [sentAt] };
    updatedAt = '0';
    messageAt = true;
    await page.reload();
    await expect(field('Last message')).toHaveText('—');
    await expect(field('Updated')).toHaveText('—');
    await expect(page.locator('.amv-msg-time')).toHaveText('—');
    expect(writes).toEqual([]);
  });
}

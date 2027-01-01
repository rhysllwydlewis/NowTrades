import { expect, test } from '@playwright/test';

const conversationId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const metadataPath = '/api/v4/messenger/admin/conversations/' + conversationId;

for (const width of [320, 390]) {
  test(`Staff history failure retains confirmed messages and retries the same cursor at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL).origin;
    await page.setViewportSize({ width, height: 844 });
    await page
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
    const cursor = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    const earlier = 'cccccccccccccccccccccccc';
    const initialMessages = [{ _id: cursor, content: 'Confirmed latest message' }];
    const earlierMessages = [{ _id: earlier, content: 'Confirmed earlier message' }];
    let malformedInitial = null;
    const cursors = [];
    const unexpected = [];
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (request.method() !== 'GET' || url.pathname.endsWith('/read')) {
        unexpected.push(url.pathname);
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
            },
          },
        });
      if (url.pathname === metadataPath + '/messages') {
        const requestedCursor = url.searchParams.get('cursor');
        cursors.push(requestedCursor);
        if (!requestedCursor)
          return route.fulfill({
            json: malformedInitial || { success: true, messages: initialMessages, hasMore: true, nextCursor: cursor },
          });
        if (cursors.length === 2)
          return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
        if (cursors.length === 3)
          return route.fulfill({
            json: { success: true, messages: initialMessages, hasMore: false },
          });
        if (cursors.length === 4)
          return route.fulfill({
            json: { success: true, messages: earlierMessages, hasMore: false, nextCursor: earlier },
          });
        await new Promise(resolve => setTimeout(resolve, 300));
        return route.fulfill({
          json: {
            success: true,
            messages: earlierMessages,
            hasMore: false,
            nextCursor: null,
          },
        });
      }
      return route.fulfill({ json: { ok: true, items: [], counts: {} } });
    });
    await page.goto('/admin-messenger-view?conversation=' + conversationId);
    const list = page.locator('#messagesList');
    const status = page.locator('#paginationInfo');
    const count = page.locator('#msgCount');
    const retry = page.getByRole('button', { name: 'Retry loading earlier messages' });
    await expect(list.getByRole('article')).toHaveCount(1);
    await page.getByRole('button', { name: 'Load earlier messages' }).click();
    await expect(status).toContainText('Earlier messages unavailable');
    await expect(status).toHaveAttribute('role', 'status');
    await expect(list).toContainText('Confirmed latest message');
    await expect(count).toHaveText('1 message loaded');
    await expect(retry).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width + 1
    );
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(retry).toBeEnabled();
    await expect(status).toContainText('Earlier messages unavailable');
    await expect(list.getByRole('article')).toHaveCount(1);
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(status).toContainText('Earlier messages unavailable');
    await expect(list.getByRole('article')).toHaveCount(1);
    await expect(count).toHaveText('1 message loaded');
    await retry.click();
    await expect(page.locator('#loadMoreBtn')).toBeDisabled();
    await expect(status).toContainText('Loading earlier messages');
    await expect(list.getByRole('article')).toHaveCount(2);
    await expect(list.locator('.amv-msg-content')).toHaveText([
      'Confirmed earlier message',
      'Confirmed latest message',
    ]);
    await expect(count).toHaveText('2 messages loaded');
    await expect(page.locator('#paginationRow')).toBeHidden();
    expect(cursors).toEqual([null, cursor, cursor, cursor, cursor]);
    // An unconfirmed first page is unavailable, not evidence of no history.
    malformedInitial = { success: true };
    await page.reload();
    await expect(list).toContainText('Failed to load messages');
    await expect(list.getByRole('article')).toHaveCount(0);
    await expect(page.locator('#paginationRow')).toBeHidden();
    malformedInitial = { success: true, messages: initialMessages, hasMore: true, nextCursor: 'invalid' };
    await page.reload();
    await expect(list).toContainText('Failed to load messages');
    await expect(list.getByRole('article')).toHaveCount(0);
    await expect(page.locator('#paginationRow')).toBeHidden();
    expect(unexpected).toEqual([]);
  });
}

import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  loginAs,
  putWithCsrf,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test('recorded job corrections update a public trade profile on the next visit @backend', async ({
  browser,
  page,
  request,
  baseURL,
}) => {
  test.slow(); // Four authenticated corrections plus public profile visits.
  test.skip(process.env.E2E_MODE !== 'full', 'Requires private disposable backend fixtures');
  const runId = createRunId('earned-rank');
  const publicPage = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
  });
  try {
    const f = await seedBackendFixtures(request, runId, { supplierTrade: true });
    const id = f.supplier.id;
    await loginAs(page, f.users.admin);
    await publicPage
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
    await publicPage.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    const endpoint = '/api/admin/suppliers/' + id + '/completed-events';
    expect((await putWithCsrf(page, endpoint, { count: '51.5' })).status()).toBe(400);
    for (const [count, name] of [
      [10, 'Established'],
      [51, 'Expert'],
      [50, 'Experienced'],
      [9, null],
    ]) {
      const saved = await putWithCsrf(page, endpoint, { count });
      expect(saved.status()).toBe(200);
      const profile = await publicPage.request.get('/api/suppliers/' + id);
      expect(profile.status()).toBe(200);
      const record = await profile.json();
      const ranks = record.badgeDetails.filter(b =>
        ['established', 'experienced', 'expert'].includes(b.id)
      );
      expect(ranks.map(b => b.name)).toEqual(name ? [name] : []);
      const visit = await publicPage.goto('/supplier?id=' + encodeURIComponent(id), {
        waitUntil: 'domcontentloaded',
      });
      expect(visit?.status()).toBe(200);
      await expect(publicPage.locator('#sp-section-badges')).toBeVisible();
      const cards = publicPage
        .locator('#sp-section-badges .sp-badge-card__name')
        .filter({ hasText: /^(Established|Experienced|Expert)$/ });
      if (name) {
        await expect(cards).toHaveText([name]);
        const group = publicPage.getByRole('list', { name: 'Trade record' });
        await expect(group.getByRole('listitem').filter({ hasText: name })).toBeVisible();
        if (count === 51) {
          for (const width of [320, 390, 768, 1440]) {
            await publicPage.setViewportSize({ width, height: 900 });
            const geometry = await group.evaluate(list => {
              const bounds = list.getBoundingClientRect();
              const cards = [...list.children];
              return {
                onscreen: bounds.left >= -1 && bounds.right <= window.innerWidth + 1,
                cardsFit: cards.every(card => card.scrollWidth <= card.clientWidth + 1),
              };
            });
            expect(geometry, `${width}px trade record`).toEqual({ onscreen: true, cardsFit: true });
            if (width === 390 || width === 1440) {
              await test.info().attach(`trade-record-${width}`, {
                body: await group.screenshot({ animations: 'disabled' }),
                contentType: 'image/png',
              });
            }
          }
          await publicPage.setViewportSize({ width: 390, height: 844 });
        }
      } else {
        await expect(cards).toHaveCount(0);
        await expect(publicPage.getByRole('list', { name: 'Trade record' })).toHaveCount(0);
      }
    }
  } finally {
    await publicPage.close();
    await cleanupBackendFixtures(request, runId);
  }
});

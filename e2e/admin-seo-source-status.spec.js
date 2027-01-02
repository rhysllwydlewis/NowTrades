import { test, expect } from '@playwright/test';

const origin = 'https://seo-source-fixture.test';
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-seo-init.js'];

test('SEO source configuration, confirmed empty data and unavailable sources remain distinct with CSV fallback', async ({
  page,
}) => {
  let mode = 'missing';
  const writes = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-seo')
      return route.fulfill({ path: 'public/admin-seo.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (route.request().method() !== 'GET') {
      writes.push(url.pathname);
      return route.fulfill({ status: 400, json: {} });
    }
    if (url.pathname.endsWith('/seo/status')) {
      if (mode === 'unavailable') return route.fulfill({ status: 503, json: { error: 'Fixture' } });
      return route.fulfill({
        json: {
          data: {
            sources: [
              {
                id: 'gsc',
                state:
                  mode === 'missing'
                    ? 'never_synced'
                    : mode === 'legacy'
                      ? 'legacy_recorded'
                      : 'fresh',
                ...(mode === 'missing'
                  ? {}
                  : {
                      lastSuccessAt: '2026-12-30T10:00:00Z',
                      lastSuccessVerified: mode !== 'legacy',
                      periodStart: '2026-12-01',
                      periodEnd: '2026-12-28',
                    }),
              },
              {
                id: 'keyword_planner_api',
                state: 'last_attempt_failed',
                lastAttemptAt: '2026-12-31T10:00:00Z',
              },
              {
                id: 'keyword_csv',
                state: 'fresh',
                lastSuccessAt: '2026-12-29T10:00:00Z',
                lastSuccessVerified: true,
              },
            ],
          },
        },
      });
    }
    if (url.pathname.endsWith('/seo/overview')) {
      const value = ['missing', 'legacy'].includes(mode) ? null : 0;
      if (mode === 'unavailable') return route.fulfill({ status: 503, json: { error: 'Fixture' } });
      return route.fulfill({
        json: {
          data: {
            totalNonBrandedQueries: value,
            totalImpressions: value,
            strikingDistanceCount: value,
            lowCtrCount: value,
            contentGapCount: value,
          },
        },
      });
    }
    if (url.pathname.endsWith('/seo/queries')) {
      return route.fulfill({
        json: {
          data: {
            rows: [],
            periodStart: ['missing', 'legacy'].includes(mode) ? null : '2026-12-01',
          },
        },
      });
    }
    return route.fulfill({ json: { data: { rows: [], items: [], dataAvailable: false } } });
  });
  await page.goto(origin + '/admin-seo');
  const bar = page.locator('#seoSourceBar');
  await expect(bar).toContainText('Configured · no successful read recorded');
  await expect(bar).toContainText('Google Ads API: Last attempt failed');
  await expect(bar).toContainText('CSV fallback: Recent import');
  await expect(page.locator('#seo-totalQueries')).toHaveText('—');
  await expect(page.locator('#seo-queriesTable')).toContainText(
    'No confirmed Search Console period'
  );
  mode = 'legacy';
  await page.reload();
  await expect(bar).toContainText('Previous result · storage unverified');
  await expect(page.locator('#seo-totalQueries')).toHaveText('—');
  mode = 'zero';
  await page.reload();
  await expect(bar).toContainText('Search Console: Last sync verified');
  await expect(bar).toContainText('Period: 2026-12-01–2026-12-28');
  await expect(page.locator('#seo-totalQueries')).toHaveText('0');
  await expect(page.locator('#seo-queriesTable')).toContainText(
    'No queries in this confirmed period'
  );
  mode = 'unavailable';
  await page.reload();
  await expect(bar).toContainText('Data source status unavailable');
  await expect(page.locator('#seo-totalQueries')).toHaveText('—');
  expect(writes).toEqual([]);
});

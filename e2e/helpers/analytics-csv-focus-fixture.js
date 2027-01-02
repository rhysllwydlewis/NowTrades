import { expect } from '@playwright/test';

// This is a layout/focus test, not a demand that an empty database sustain an
// analytics report. Model both an unavailable receipt and a confirmed current
// period without collecting any events or reading an actual report.
export async function verifyAnalyticsCsvFocus(page, width, url) {
  const origin = new URL(url).origin;
  const endpoint = '/api/v1/analytics/behaviour/admin/';
  const dayMs = 86400000;
  const endMs = Date.parse('2026-12-15T19:32:10Z');
  let confirmed = false;

  await page.route(
    candidate => candidate.origin === origin && candidate.pathname === endpoint + 'status',
    route =>
      route.fulfill({
        json: {
          status: {
            enabled: true,
            eventCount: confirmed ? 2 : 0,
            earliestEventAt: confirmed ? new Date(endMs - 60 * dayMs).toISOString() : null,
            latestEventAt: confirmed ? new Date(endMs - dayMs).toISOString() : null,
            retentionDays: 180,
            heartbeatSeconds: 15,
          },
        },
      })
  );
  await page.route(
    candidate => candidate.origin === origin && candidate.pathname === endpoint + 'summary',
    route => {
      const requestUrl = new URL(route.request().url());
      const days = Number(requestUrl.searchParams.get('days'));
      const offsetDays = Number(requestUrl.searchParams.get('offsetDays'));
      const end = endMs - offsetDays * dayMs;
      return route.fulfill({
        json: {
          summary: {
            periodDays: days,
            window: {
              start: new Date(end - days * dayMs).toISOString(),
              end: new Date(end).toISOString(),
              offsetDays,
            },
            totals: {
              sessions: confirmed && offsetDays === 0 ? 1 : 0,
              pageViews: confirmed && offsetDays === 0 ? 1 : 0,
            },
          },
        },
      });
    }
  );

  await page.setViewportSize({ width, height: 844 });
  await page.goto(url);
  const button = page.getByRole('button', { name: 'Export current period CSV', exact: true });
  const coverage = page.locator('#analyticsCoverageSummary');
  const assertLayout = async () => {
    await expect(button).toBeVisible();
    const bounds = await button.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(await button.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(bounds.height).toBeGreaterThanOrEqual(44);
  };

  await expect(coverage).toContainText('retained coverage unknown');
  await expect(button).toBeDisabled();
  await assertLayout();
  await button.focus();
  await expect(button).not.toBeFocused();

  confirmed = true;
  await page
    .getByRole('combobox', { name: 'Behaviour analytics reporting period' })
    .selectOption('7');
  await expect(coverage).toContainText('(full)');
  await expect(button).toBeEnabled();
  await expect(page.locator('#baSessions')).toHaveText('1');
  await assertLayout();
  await button.focus();
  await expect(button).toBeFocused();
}

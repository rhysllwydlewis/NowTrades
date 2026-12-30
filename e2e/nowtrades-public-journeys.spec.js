import { expect, test } from '@playwright/test';

const publicTrade = (index, overrides = {}) => ({
  id: `synthetic-trade-${index}`,
  ownerUserId: `synthetic-owner-${index}`,
  name: `Synthetic Trade ${index}`,
  category: 'Plumbing',
  location: 'Cardiff',
  approved: true,
  averageRating: 4.5,
  rating: 4.5,
  reviewCount: 4,
  publicProfilePath: `/supplier/synthetic-trade-${index}`,
  topPackages: Array.from({ length: 4 }, (_, i) => ({
    id: `synthetic-service-${index}-${i}`,
    title: `Service ${i + 1}`,
    price: '£100',
  })),
  ...overrides,
});

function searchResult(results, page = 1, totalPages = 1) {
  return {
    data: {
      results,
      pagination: { total: totalPages, page, totalPages, limit: 20 },
      appliedSort: 'relevance',
    },
  };
}

async function publicPage(page, baseURL) {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  // These checks are wholly synthetic and may neither call real providers nor send requests externally.
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin !== new URL(baseURL).origin) {
      return route.abort();
    }
    return route.continue();
  });
}

test('project form is inert until its handler is ready and never sends entries in a GET URL', async ({
  page,
  baseURL,
}) => {
  await publicPage(page, baseURL);
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  await page.route('**/assets/js/pages/nowtrades-project.js?*', async route => {
    await gate;
    return route.continue();
  });
  try {
    await page.goto('/start', { waitUntil: 'commit' });
    const form = page.locator('#nt-project-form');
    const save = page.locator('#nt-save-project');
    await expect(form).toHaveAttribute('inert', '');
    await expect(form).toHaveAttribute('method', 'post');
    await expect(save).toBeDisabled();
    release();
    await expect(form).not.toHaveAttribute('inert', '');
    await expect(save).toBeEnabled();
    await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: null } }));
    await page.locator('#nt-name').fill('Synthetic confidential project');
    await page.locator('#nt-type').selectOption('Plumbing');
    await page.locator('#nt-location').fill('Cardiff');
    await page.locator('#nt-notes').fill('Synthetic private test notes');
    await save.click();
    await expect(page).toHaveURL(/\/auth\?redirect=%2Fstart$/);
    expect(page.url()).not.toContain('confidential');
    expect(page.url()).not.toContain('notes');
    const draft = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('nowtrades-project-draft-v1'))
    );
    expect(draft.data).toMatchObject({
      name: 'Synthetic confidential project',
      location: 'Cardiff',
      notes: 'Synthetic private test notes',
    });
    await page.goto('/start');
    await expect(page.locator('#nt-name')).toHaveValue('Synthetic confidential project');
    await expect(page.locator('#nt-notes')).toHaveValue('Synthetic private test notes');
  } finally {
    release();
  }
});

test('without scripts the project form cannot submit to its URL', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  try {
    const page = await context.newPage();
    await publicPage(page, baseURL);
    await page.goto('/start');
    await expect(page.locator('#nt-project-form')).toHaveAttribute('method', 'post');
    await expect(page.locator('#nt-project-form')).toHaveAttribute('action', '/api/v1/me/plans');
    await expect(page.locator('#nt-project-form')).toHaveAttribute('inert', '');
    await expect(page.locator('#nt-save-project')).toBeDisabled();
    await expect(page.locator('#nt-project-readiness')).toHaveText(
      'JavaScript is required to save your project.'
    );
  } finally {
    await context.close();
  }
});

test('directory preserves earlier pages on failure and binds existing controls only once', async ({
  page,
  baseURL,
}) => {
  await publicPage(page, baseURL);
  const requested = [];
  let failed = false;
  await page.route('**/api/v2/search/suppliers?*', route => {
    const num = Number(new URL(route.request().url()).searchParams.get('page'));
    requested.push(num);
    if (num === 2 && !failed) {
      failed = true;
      return route.fulfill({ status: 503, json: { error: 'Temporary fixture failure' } });
    }
    return route.fulfill({ json: searchResult([publicTrade(num)], num, 3) });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/suppliers');
  const cards = page.locator('.sp-card');
  const initial = cards.first();
  const position = initial.locator('[data-pkg-position]');
  await expect(cards).toHaveCount(1);
  await initial.locator('.sp-pkg-arrow--next').click();
  await expect(position).toHaveText('2 of 4');
  const more = page.locator('#load-more-btn');
  await expect(more).toContainText('1 / 3');
  await more.click();
  await expect(
    page.getByRole('alert', { name: '' }).filter({ hasText: 'Could not load more tradespeople' })
  ).toHaveCount(1);
  await expect(cards).toHaveCount(1);
  await expect(more).toBeEnabled();
  await expect(more).toContainText('1 / 3');
  await more.click();
  await expect(cards).toHaveCount(2);
  await expect(more).toContainText('2 / 3');
  await expect(position).toHaveText('2 of 4');
  await initial.locator('.sp-pkg-arrow--next').click();
  await expect(position).toHaveText('3 of 4');
  await more.click();
  await expect(cards).toHaveCount(3);
  await expect(more).toHaveCount(0);
  expect(requested).toEqual([1, 2, 2, 3]);
});

test('directory URL navigation and chip removal keep controls consistent', async ({
  page,
  baseURL,
}) => {
  await publicPage(page, baseURL);
  await page.route('**/api/v2/search/suppliers?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const category = params.get('category') || 'Plumbing';
    return route.fulfill({ json: searchResult([publicTrade(1, { category })]) });
  });
  await page.goto('/suppliers');
  await expect(page.locator('.sp-card')).toHaveCount(1);
  await page.locator('#filterCategory').selectOption('Roofing');
  await expect(page.getByRole('button', { name: 'Remove filter: Roofing' })).toBeVisible();
  await page.goBack();
  await expect(page.locator('#filterCategory')).toHaveValue('');
  await expect(page.locator('[data-quick-category="Roofing"]')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await page.goForward();
  await expect(page.locator('#filterCategory')).toHaveValue('Roofing');
  await expect(page.getByRole('button', { name: 'Remove filter: Roofing' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove filter: Roofing' }).click();
  await expect(page.locator('[data-quick-category="Roofing"]')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(page.locator('#filterCategory')).toHaveValue('');
  await page.goto('/suppliers?priceLevel=-50');
  await expect(page.locator('.sp-card')).toHaveCount(1);
  await expect(page.locator('#filterPrice')).toHaveValue('');
});

test('directory names with punctuation remain literal in attributes and quote payloads', async ({
  page,
  baseURL,
}) => {
  await publicPage(page, baseURL);
  const name = 'O\'Connor "Heating" & Plumbing';
  const serviceName = 'Repair "plus" service';
  await page.route('**/api/v2/search/suppliers?*', route =>
    route.fulfill({
      json: searchResult([
        publicTrade(7, {
          name,
          topPackages: [{ id: 'synthetic-service', title: serviceName, price: '£100' }],
        }),
      ]),
    })
  );
  await page.goto('/suppliers');
  const card = page.locator('.sp-card');
  await expect(card).toHaveAttribute('aria-label', name);
  await expect(card.locator('.btn-request-trade-quote')).toHaveAttribute(
    'data-supplier-name',
    name
  );
  await expect(card.locator('.btn-add-to-plan')).toHaveAttribute('data-package-title', serviceName);
  await expect(card.locator('.sp-pkg-label')).toHaveText('Services');
  await card.locator('.btn-request-trade-quote').click();
  await expect(page.locator('#quote-request-modal')).not.toHaveAttribute('inert', '');
  await expect(page.locator('#quote-request-modal')).toContainText(name);
});

for (const width of [320, 768, 1440]) {
  test(`trade search has one truthful result summary at ${width}px`, async ({ page, baseURL }) => {
    await publicPage(page, baseURL);
    await page.setViewportSize({ width, height: 844 });
    let total = 0;
    await page.route('**/api/v2/search/suppliers?*', route =>
      route.fulfill({
        json: {
          data: {
            results: total ? [publicTrade(1)] : [],
            pagination: { total, page: 1, totalPages: 1 },
            appliedSort: 'relevance',
          },
        },
      })
    );
    await page.goto('/suppliers');
    const count = page.locator('#resultCount');
    await expect(page.getByRole('heading', { name: 'No tradespeople listed yet' })).toBeVisible();
    await expect(count).toBeEmpty();
    await expect(
      page.getByRole('link', { name: 'List your business', exact: true }).last()
    ).toBeVisible();
    await expect(page.locator('[data-quick-category="Building"] img')).toHaveAttribute(
      'src',
      /icon-building\.svg/
    );
    const placeholder = page.locator('.sp-filter-control[placeholder]').first();
    expect(await placeholder.evaluate(el => getComputedStyle(el, '::placeholder').color)).toBe(
      'rgb(89, 101, 121)'
    );
    await page.locator('[data-quick-category="Building"]').click();
    await expect(
      page.getByRole('heading', { name: 'No tradespeople match your search' })
    ).toBeVisible();
    total = 1;
    await page.locator('#clear-filters-btn').click();
    await expect(count).toHaveText('1 tradesperson found');
    await expect(page.locator('#results-context')).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
  });
}

test('directory labels city-centre estimates separately from actual distances', async ({
  page,
  baseURL,
}) => {
  await publicPage(page, baseURL);
  await page.route('**/api/v2/search/suppliers?*', route =>
    route.fulfill({
      json: searchResult([
        publicTrade(1, { distanceMiles: 124, distanceBasis: 'city-centre' }),
        publicTrade(2, { distanceMiles: 0, distanceBasis: 'city-centre' }),
        publicTrade(3, { distanceMiles: 2.35 }),
        publicTrade(4),
      ]),
    })
  );
  await page.goto('/suppliers');
  const cards = page.locator('.sp-card');
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(0)).toContainText('About 124 mi to city centre');
  await expect(cards.nth(1)).toContainText('Under 1 mi to city centre');
  await expect(cards.nth(2)).toContainText('2.4 mi');
  await expect(cards.nth(2)).not.toContainText('city centre');
  await expect(cards.nth(3).locator('.sp-badge--distance')).toHaveCount(0);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const fits = await cards.first().evaluate(card => {
      const badge = card.querySelector('.sp-badge--distance');
      const box = card.getBoundingClientRect();
      const tag = badge.getBoundingClientRect();
      const profile = badge.closest('.sp-card-badges').getBoundingClientRect();
      return (
        tag.width > 0 &&
        tag.left >= profile.left - 1 &&
        tag.right <= profile.right + 1 &&
        tag.right <= box.right + 1 &&
        document.documentElement.scrollWidth <= innerWidth + 1
      );
    });
    expect(fits, `city-centre label fits the card at ${width}px`).toBe(true);
  }
});

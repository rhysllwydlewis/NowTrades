const { expect, test } = require('@playwright/test');

const destination = '/api/v1/public/homepage-featured';
const organicUrl = '**/api/v2/search/suppliers?limit=20&sortBy=rating';

function card(id, name, extras = {}) {
  return {
    id,
    name,
    approved: true,
    category: 'Plumbing',
    location: 'Cardiff',
    publicProfilePath: `/supplier/${id}--0123456789abcdef`,
    averageRating: 4.5,
    reviewCount: 4,
    ...extras,
  };
}

const promoted = card('harbour-plumbing', 'Harbour Plumbing', {
  description_short: 'Heating and plumbing services across Cardiff.',
  canRequestQuote: true,
  promotedService: {
    id: 'annual-maintenance',
    title: 'Annual boiler maintenance and safety service',
  },
});
const organic = [
  card('alder-plumbing', 'Alder Plumbing'),
  card('harbour-plumbing', 'Harbour Plumbing'),
  card('birch-plumbing', 'Birch Plumbing'),
  card('elm-plumbing', 'Elm Plumbing'),
];

async function visit(page, promotionResponse, organicResponse) {
  await page.route(`**${destination}`, route => route.fulfill(promotionResponse));
  await page.route(organicUrl, route => route.fulfill(organicResponse));
  await page.goto('/');
  const reject = page.locator('#cookie-consent-reject');
  if (await reject.isVisible()) await reject.click();
  await page.locator('#featured-trades').scrollIntoViewIfNeeded();
  return page.locator('#nt-featured');
}

for (const width of [320, 390, 1440]) {
  test(`commercial placement is distinguishable and does not reorder organic results at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const featured = await visit(
      page,
      { json: { items: [promoted] } },
      { json: { data: { results: organic } } }
    );
    const cards = featured.locator('.nt-profile');
    await expect(cards.locator('h3')).toHaveText([
      'Harbour Plumbing',
      'Alder Plumbing',
      'Birch Plumbing',
    ]);
    await expect(cards.getByText('Sponsored service', { exact: true })).toHaveCount(1);
    await expect(cards.first().getByRole('button', { name: 'Request a quote' })).toBeVisible();
    const service = cards.first().getByRole('link', { name: promoted.promotedService.title });
    await expect(service).toHaveAttribute('href', '/package/annual-maintenance');
    await expect(cards.first().getByRole('link', { name: 'View profile' })).toHaveAttribute(
      'href',
      promoted.publicProfilePath
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page
      .locator('#featured-trades')
      .screenshot({ path: test.info().outputPath('featured-section.png') });
    await service.click();
    await expect(page).toHaveURL(/\/package\/annual-maintenance$/);
  });
}

test('expired or unavailable placement data leaves the genuine organic ranking unchanged', async ({
  page,
}) => {
  const featured = await visit(
    page,
    { status: 503, json: { items: [] } },
    { json: { data: { results: organic } } }
  );
  await expect(featured.locator('.nt-profile h3')).toHaveText([
    'Alder Plumbing',
    'Harbour Plumbing',
    'Birch Plumbing',
  ]);
  await expect(featured.getByText('Sponsored service', { exact: true })).toHaveCount(0);
});

test('malformed paid links and an organic payload cannot introduce misleading promoted labels', async ({
  page,
}) => {
  const fakePromotion = {
    ...promoted,
    promotedService: { id: '../other-page', title: 'Untrusted link' },
  };
  const derivedOrganic = [
    { ...organic[0], promotedService: { id: 'other', title: 'Untrusted organic label' } },
    ...organic.slice(1),
  ];
  const featured = await visit(
    page,
    { json: { items: [fakePromotion] } },
    { json: { data: { results: derivedOrganic } } }
  );
  await expect(featured.locator('.nt-profile h3')).toHaveText([
    'Alder Plumbing',
    'Harbour Plumbing',
    'Birch Plumbing',
  ]);
  await expect(featured.getByText('Sponsored service', { exact: true })).toHaveCount(0);
  await expect(featured.getByText('Untrusted link')).toHaveCount(0);
  await expect(featured.getByText('Untrusted organic label')).toHaveCount(0);
});

test('independently verified placement remains useful if ordinary search is unavailable', async ({
  page,
}) => {
  const featured = await visit(page, { json: { items: [promoted] } }, { status: 503, json: {} });
  await expect(featured.locator('.nt-profile h3')).toHaveText(['Harbour Plumbing']);
  await expect(featured.getByText('Sponsored service', { exact: true })).toHaveCount(1);
});

test('empty catalogue shows no invented businesses', async ({ page }) => {
  const featured = await visit(page, { json: { items: [] } }, { json: { data: { results: [] } } });
  await expect(
    featured.getByText('No trade profiles are available yet.', { exact: false })
  ).toBeVisible();
  await expect(featured.locator('.nt-profile')).toHaveCount(0);
});

test('sponsored service quote action opens the genuine existing form for that business', async ({
  page,
}) => {
  const featured = await visit(
    page,
    { json: { items: [promoted] } },
    { json: { data: { results: organic } } }
  );
  const button = featured
    .locator('.nt-profile')
    .first()
    .getByRole('button', { name: 'Request a quote' });
  await expect(page.locator('#quote-request-modal')).toBeAttached();
  await button.click();
  const dialog = page.locator('#quote-request-modal');
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog.locator('#quote-suppliers-list')).toContainText('Harbour Plumbing');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveAttribute('inert', '');
  await expect(button).toBeFocused();
});

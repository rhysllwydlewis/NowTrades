import { expect, test } from '@playwright/test';

const buyer = { id: 'fixture-buyer-one', role: 'customer', name: 'Synthetic buyer' };
const trade = {
  id: 'fixture-trade-one',
  ownerUserId: 'fixture-owner-one',
  name: 'Synthetic Plumbing',
  category: 'Plumbing',
  location: 'Cardiff',
  approved: true,
  publicProfilePath: '/supplier/synthetic-plumbing--0123456789abcdef',
};
const service = {
  id: 'fixture-service-one',
  supplierId: trade.id,
  slug: 'fixture-tap-repair',
  title: 'Kitchen tap repair',
  description: 'Replace a worn tap cartridge and check for leaks.',
  price: 95,
  price_display: '£95',
  location: trade.location,
  approved: true,
  gallery: [],
};
const directory = {
  ...trade,
  topPackages: [service, { ...service, id: 'fixture-service-two', title: 'Pipework inspection' }],
};

async function setup(page, baseURL) {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin !== new URL(baseURL).origin) return route.abort();
    return route.continue();
  });
  await page.route('**/api/v2/search/suppliers?*', route =>
    route.fulfill({
      json: {
        data: {
          results: [directory],
          pagination: { page: 1, totalPages: 1, total: 1 },
          appliedSort: 'relevance',
        },
      },
    })
  );
  await page.route('**/api/packages/*', route =>
    route.fulfill({
      json: {
        package: service,
        supplier: trade,
        categories: [{ slug: 'plumbing', name: 'Plumbing' }],
      },
    })
  );
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'local-fixture' } })
  );
}

async function shortlistFixture(page) {
  let items = [];
  let failNext = true;
  const mutations = [];
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: buyer } }));
  await page.route('**/api/v1/shortlist**', route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { success: true, data: { items } } });
    mutations.push({
      method: req.method(),
      account: req.headers()['x-shortlist-account'],
      body: req.postDataJSON(),
    });
    if (failNext) {
      failNext = false;
      return route.fulfill({
        status: 503,
        json: { success: false, error: 'Fixture storage unavailable' },
      });
    }
    if (req.method() === 'POST') {
      const item = req.postDataJSON();
      items.push(item);
      return route.fulfill({ json: { success: true, data: { item } } });
    }
    items = [];
    return route.fulfill({ json: { success: true } });
  });
  return {
    mutations,
    fail() {
      failNext = true;
    },
  };
}

test('directory shortlist changes only after confirmed persistence', async ({ page, baseURL }) => {
  await setup(page, baseURL);
  const fixture = await shortlistFixture(page);
  await page.goto('/suppliers');
  const save = page.locator('.btn-shortlist');
  await expect(save).toBeVisible();
  await save.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Could not update your shortlist' })
  ).toBeVisible();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  fixture.fail();
  await save.click();
  await expect(save).toBeEnabled();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  expect(fixture.mutations.map(row => row.method)).toEqual(['POST', 'POST', 'DELETE', 'DELETE']);
  expect(fixture.mutations.every(row => row.account === buyer.id)).toBeTruthy();
});

test('service shortlist save/remove failures never falsely change state', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  const fixture = await shortlistFixture(page);
  await page.goto('/package/fixture-tap-repair');
  const save = page.locator('#pkg-save-package-btn');
  await expect(save).toHaveText('♡ Save service');
  await save.click();
  await expect(page.locator('#pkg-action-status')).toContainText('Could not update your shortlist');
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  fixture.fail();
  await save.click();
  await expect(page.locator('#pkg-action-status')).toContainText('Could not update your shortlist');
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  const [attempt] = fixture.mutations;
  expect(attempt.body).toMatchObject({
    type: 'package',
    id: service.id,
    href: '/package/fixture-tap-repair',
  });
  expect(fixture.mutations.every(row => row.account === buyer.id)).toBeTruthy();
});

test('selected service survives guest auth and failed project save with stable exact retry key', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  let signedIn = false;
  const attempts = [];
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: signedIn ? buyer : null } })
  );
  // Static server's dashboard gate uses its own cookie fixture; only observe
  // the genuine successful navigation target here, the backend suite verifies persistence.
  await page.route('**/dashboard/customer', route =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Customer dashboard fixture</h1>' })
  );
  await page.route('**/api/v1/me/plans', route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fulfill({ json: { plans: [] } });
    attempts.push({ body: req.postDataJSON(), account: req.headers()['x-project-account'] });
    return attempts.length === 1
      ? route.fulfill({ status: 503, json: { error: 'Temporary fixture error' } })
      : route.fulfill({ json: { ok: true, plan: { id: 'fixture-project' } } });
  });
  await page.goto('/package/fixture-tap-repair');
  await page.locator('#pkg-add-to-plan-btn').click();
  await expect(page).toHaveURL(
    /\/start\?packageId=fixture-service-one&supplierId=fixture-trade-one$/
  );
  await expect(page.locator('#nt-project-service-title')).toHaveText(service.title);
  await expect(page.locator('#nt-project-service-status')).toContainText('not booked or paid for');
  await expect(page.locator('#nt-type')).toHaveValue('Plumbing');
  await page.locator('#nt-name').fill('My synthetic repair');
  await page.locator('#nt-save-project').click();
  await expect(page).toHaveURL(/\/auth\?/);
  const target = new URL(page.url()).searchParams.get('redirect');
  expect(target).toContain('packageId=fixture-service-one');
  expect(page.url()).not.toContain('My%20synthetic');
  signedIn = true;
  await page.goto(target);
  await expect(page.locator('#nt-name')).toHaveValue('My synthetic repair');
  await expect(page.locator('#nt-save-project')).toBeEnabled();
  await page.locator('#nt-save-project').click();
  await expect(page.locator('#nt-project-status')).toHaveText('Temporary fixture error');
  await page.reload();
  await expect(page.locator('#nt-name')).toHaveValue('My synthetic repair');
  await expect(page.locator('#nt-save-project')).toBeEnabled();
  await page.locator('#nt-save-project').click();
  await expect(page).toHaveURL(/\/dashboard\/customer/);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].body).toMatchObject({ name: 'My synthetic repair', packages: [service.id] });
  expect(attempts[0].body.requestId).toMatch(/^[a-f0-9-]{36}$/i);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0].account).toBe(buyer.id);
});

test('cannot silently save an unverified service or restore another account’s project draft', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: buyer } }));
  await page.goto('/start');
  await expect(page.locator('#nt-save-project')).toBeEnabled();
  await page.evaluate(() =>
    sessionStorage.setItem(
      'nowtrades-project-draft-v1',
      JSON.stringify({
        savedAt: Date.now(),
        ownerId: 'another-account',
        context: { quote: null, packageId: null, supplierId: null },
        data: { name: 'Other account private project', notes: 'Other account private notes' },
      })
    )
  );
  await page.reload();
  await expect(page.locator('#nt-project-status')).toContainText(
    'different or unconfirmed account'
  );
  await expect(page.locator('#nt-notes')).toBeEmpty();
  await page.goto('/start?packageId=fixture-service-one&supplierId=wrong-business');
  await expect(page.locator('#nt-project-service-status')).toContainText(
    'unavailable or could not be verified'
  );
  await expect(page.locator('#nt-save-project')).toBeDisabled();
  await page.locator('#nt-project-service-remove').click();
  await expect(page.locator('#nt-project-service')).toBeHidden();
  await expect(page.locator('#nt-save-project')).toBeEnabled();
  await expect(page).toHaveURL(/\/start$/);
});

test('two-service carousel stays operable crossing desktop and mobile width both ways', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/suppliers');
  const next = page.locator('.sp-pkg-arrow--next');
  await expect(next).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.locator('[data-pkg-position]')).toHaveText('2 of 2');
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(next).toBeDisabled();
  await expect(page.locator('.sp-pkg-arrow--prev')).toBeDisabled();
  await expect(page.locator('.sp-pkg-carousel-track')).toHaveCSS(
    'transform',
    'matrix(1, 0, 0, 1, 0, 0)'
  );
});

test('private service preview never exposes buyer actions even for a draft', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  await page.route('**/api/packages/*?preview=true', route =>
    route.fulfill({
      json: {
        preview: true,
        package: { ...service, approved: false },
        supplier: trade,
        categories: [],
      },
    })
  );
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: trade.ownerUserId, role: 'supplier' } } })
  );
  await page.goto('/package?id=fixture-service-one&preview=true');
  await expect(page.locator('#package-preview-banner')).toBeVisible();
  await expect(page.locator('#package-title')).toHaveText(service.title);
  await expect(page.locator('#pkg-save-package-btn')).toBeHidden();
  await expect(page.locator('#pkg-add-to-plan-btn')).toBeHidden();
  await expect(page.locator('#pkg-save-btn')).toBeHidden();
  await expect(page.locator('#pkg-message-btn')).toBeHidden();
  await expect(page.locator('#pkg-view-profile-btn')).toBeHidden();
});

test('profile service state exposes a retry, accepts latest response, and opens explicit owner preview', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  const { readFileSync } = await import('node:fs');
  const html = readFileSync('public/supplier.html', 'utf8');
  await page.route('**/supplier/fixture-private-profile?*', route =>
    route.fulfill({ contentType: 'text/html', body: html })
  );
  await page.route('**/api/suppliers/fixture-trade-one?*', route => route.fulfill({ json: trade }));
  await page.route('**/api/suppliers/fixture-trade-one', route => route.fulfill({ json: trade }));
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: trade.ownerUserId, role: 'supplier' } } })
  );
  let loaded = 0;
  await page.route('**/api/supplier-profile/fixture-trade-one/package-cards?*', route => {
    expect(new URL(route.request().url()).searchParams.get('preview')).toBe('true');
    loaded += 1;
    return loaded === 1
      ? route.fulfill({ status: 503, json: { error: 'Fixture service outage' } })
      : route.fulfill({
          json: {
            items: [
              {
                ...service,
                approved: false,
                detailUrl: '/package/public-only',
                imageUrl: '/assets/images/package-placeholder.webp',
              },
            ],
          },
        });
  });
  await page.goto('/supplier/fixture-private-profile?id=fixture-trade-one&preview=true');
  const root = page.locator('#supplier-package-cards-root');
  await expect(root).toHaveAttribute('data-service-state', 'error');
  await root.getByRole('button', { name: 'Try again' }).click();
  await expect(root).toHaveAttribute('data-service-state', 'ready');
  await expect(
    root.getByRole('link', { name: 'View details for Kitchen tap repair' }).first()
  ).toHaveAttribute('href', '/package?id=fixture-service-one&preview=true');
  await expect(root.locator('.btn-add-to-plan')).toHaveCount(0);
  // Render generation check: older response must not replace newer accepted state.
  await page.evaluate(async () => {
    const api = window.SupplierProfilePackagesV2;
    let release;
    const slow = api.loadSupplierPackagesV2({
      supplierId: 'fixture-trade-one',
      fetch: () =>
        new Promise(resolve => {
          release = resolve;
        }),
    });
    await api.loadSupplierPackagesV2({
      supplierId: 'fixture-trade-one',
      fetch: async () => ({ ok: true, json: async () => ({ items: [] }) }),
    });
    release({
      ok: true,
      json: async () => ({ items: [{ id: 'stale-service', title: 'Stale service' }] }),
    });
    await slow;
  });
  await expect(root).toHaveAttribute('data-service-state', 'empty');
  await expect(root).not.toContainText('Stale service');
});

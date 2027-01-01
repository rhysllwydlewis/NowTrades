import { test, expect } from '@playwright/test';
const origin = 'https://service-receipts-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/pages/admin-packages-init.js',
];

for (const width of [320, 1440]) {
  test(`service form preserves draft and requires matching write receipts at ${width}px`, async ({
    page,
  }) => {
    const supplier = { id: 'supplier-fixture', name: 'Synthetic trades' };
    const rows = [
      {
        id: 'service-existing',
        supplierId: supplier.id,
        title: 'Existing service',
        description: 'Inert fixture',
        price: '£100',
        price_display: '£100',
        image: '/assets/images/placeholders/package-event.svg',
        approved: false,
        featured: false,
      },
    ];
    const attempts = { create: 0, edit: 0, approve: 0 };
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-packages')
        return route.fulfill({ path: 'public/admin-packages.html', contentType: 'text/html' });
      if (
        scripts.includes(url.pathname) ||
        (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture-csrf' } });
      if (url.pathname === '/api/admin/suppliers')
        return route.fulfill({ json: { items: [supplier] } });
      if (url.pathname === '/api/admin/packages' && req.method() === 'GET')
        return route.fulfill({ json: { items: rows } });
      if (url.pathname === '/api/admin/packages' && req.method() === 'POST') {
        attempts.create++;
        const body = req.postDataJSON();
        if (attempts.create === 1)
          return route.fulfill({
            json: { success: true, package: { ...body, id: 'unconfirmed-fixture' } },
          });
        const row = { ...body, id: 'confirmed-fixture', price: body.price_display };
        rows.push(row);
        return route.fulfill({
          status: 201,
          json: { success: true, outcome: 'changed', changed: true, package: row },
        });
      }
      if (url.pathname === '/api/admin/packages/service-existing' && req.method() === 'PUT') {
        attempts.edit++;
        const body = req.postDataJSON();
        if (attempts.edit === 1)
          return route.fulfill({ status: 503, json: { error: 'Fixture storage unavailable.' } });
        Object.assign(rows[0], body, { price: body.price_display });
        return route.fulfill({
          json: { success: true, outcome: 'changed', changed: true, package: rows[0] },
        });
      }
      if (
        url.pathname === '/api/admin/packages/service-existing/approve' &&
        req.method() === 'POST'
      ) {
        attempts.approve++;
        if (attempts.approve === 1)
          return route.fulfill({
            json: {
              success: true,
              changed: true,
              outcome: 'changed',
              package: { ...rows[0], approved: false },
            },
          });
        rows[0].approved = true;
        return route.fulfill({
          json: { ok: true, success: true, changed: true, outcome: 'changed', package: rows[0] },
        });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(`${origin}/admin-packages`);
    await expect(page.getByText('Existing service', { exact: true })).toBeVisible();
    await page.locator('#addPackageBtn').click();
    await page.locator('#packageSupplierId').selectOption(supplier.id);
    await page.locator('#packageTitle').fill('New service fixture');
    await page.locator('#packageDescription').fill('Synthetic draft retained');
    await page.locator('#packagePrice').fill('£150');
    const zone = page.locator('#imageUploadZone');
    await expect(page.locator('#serviceImagePolicy')).toContainText('Image upload unavailable');
    await expect(zone).toHaveAttribute('aria-disabled', 'true');
    await expect(zone).toHaveCSS('cursor', 'not-allowed');
    await expect(page.locator('#imageFileInput')).toBeDisabled();
    await zone.focus();
    await zone.press('Enter');
    await zone.evaluate(element => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['inert fixture'], 'unavailable.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('#serviceImageSelectionStatus')).toBeHidden();
    await expect(page.locator('#imagePreview')).toBeHidden();
    await page.locator('#savePackageBtn').click();
    await expect(page.locator('.admin-toast-error')).toContainText(
      'Service change was not confirmed'
    );
    await expect(page.locator('#packageFormSection')).toBeVisible();
    await expect(page.locator('#packageTitle')).toHaveValue('New service fixture');
    await expect(page.locator('#packageDescription')).toHaveValue('Synthetic draft retained');
    await expect(page.locator('#packageId')).toHaveValue('');
    await page.locator('#savePackageBtn').click();
    await expect(page.locator('#packageFormSection')).toBeHidden();
    await expect(page.getByText('New service fixture', { exact: true })).toBeVisible();
    await page.locator('[data-action="editPackage"][data-id="service-existing"]').click();
    await page.locator('#packageTitle').fill('Revised service');
    await page.locator('#packagePrice').fill('£200');
    await page.locator('#savePackageBtn').click();
    await expect(page.locator('.admin-toast-error').last()).toContainText(
      'Fixture storage unavailable'
    );
    await expect(page.locator('#packageTitle')).toHaveValue('Revised service');
    await expect(page.locator('#packagePrice')).toHaveValue('£200');
    await expect(page.locator('#packageFormSection')).toBeVisible();
    await page.locator('#savePackageBtn').click();
    await expect(page.locator('#packageFormSection')).toBeHidden();
    await expect(page.getByText('Revised service', { exact: true })).toBeVisible();
    const flag = page.locator('[data-action="toggleApproval"][data-id="service-existing"]');
    await flag.click();
    await expect(page.locator('.admin-toast-error').last()).toContainText(
      'Saved service details were not confirmed'
    );
    await expect(flag).toHaveText('Approve');
    await flag.click();
    await expect(flag).toHaveText('Unapprove');
    expect(attempts).toEqual({ create: 2, edit: 2, approve: 2 });
  });
}

test('image receipt failure retains draft and confirmed attachment retries only remaining metadata', async ({
  page,
}) => {
  const supplier = { id: 'supplier-fixture', name: 'Synthetic trades' };
  const oldImage = '/assets/images/placeholders/package-event.svg';
  const imageUrl = '/api/photos/new-fixture';
  const row = {
    id: 'service-image-fixture',
    supplierId: supplier.id,
    title: 'Synthetic service',
    description: 'Inert original',
    price: '£100',
    price_display: '£100',
    image: oldImage,
    approved: false,
    featured: false,
  };
  let attachments = 0;
  let edits = 0;
  let creates = 0;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-packages')
      return route.fulfill({ path: 'public/admin-packages.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-only' } });
    if (url.pathname === '/api/admin/packages' && req.method() === 'POST') {
      creates++;
      return route.fulfill({ status: 503, json: { error: 'Unexpected fixture create' } });
    }
    if (url.pathname === '/api/admin/packages/image-upload-policy')
      return route.fulfill({ json: { policy: { allowedTypes: ['image/png'], allowedFormats: ['PNG'], maxBytes: 1024 } } });
    if (url.pathname === '/api/admin/suppliers')
      return route.fulfill({ json: { items: [supplier] } });
    if (url.pathname === '/api/admin/packages' && req.method() === 'GET')
      return route.fulfill({ json: { items: [row] } });
    if (
      url.pathname === '/api/v1/admin/packages/service-image-fixture/image' &&
      req.method() === 'POST'
    ) {
      attachments++;
      if (attachments === 1)
        return route.fulfill({
          json: { ok: true, imageUrl, package: { ...row, image: imageUrl } },
        });
      row.image = imageUrl;
      return route.fulfill({
        json: {
          ok: true,
          success: true,
          changed: true,
          outcome: 'changed',
          imageUrl,
          package: row,
        },
      });
    }
    if (url.pathname === '/api/admin/packages/service-image-fixture' && req.method() === 'PUT') {
      edits++;
      const body = req.postDataJSON();
      expect(body.image).toBe(imageUrl);
      expect(body.title).toBe('Revised synthetic service');
      if (edits === 1)
        return route.fulfill({ status: 503, json: { error: 'Synthetic metadata outage' } });
      Object.assign(row, body, { price: body.price_display });
      return route.fulfill({
        json: { success: true, changed: true, outcome: 'changed', package: row },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin-packages`);
  await page.locator('#addPackageBtn').click();
  await page.locator('#packageSupplierId').selectOption(supplier.id);
  await page.locator('#packageTitle').fill('New fixture service');
  await page.locator('#packageDescription').fill('Synthetic service details');
  await page.locator('#packagePrice').fill('£125');
  await expect(page.locator('#imageFileInput')).toBeEnabled();
  await page.locator('#imageFileInput').setInputFiles({
    name: 'unsupported.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('inert unsupported fixture'),
  });
  await expect(page.locator('#serviceImageSelectionStatus')).toContainText('Select PNG');
  await page.locator('#savePackageBtn').click();
  await expect(page.locator('.admin-toast-error').last()).toContainText('Choose a supported image');
  expect(creates).toBe(0);
  await page.locator('#cancelFormBtn').click();
  await page.locator('[data-action="editPackage"][data-id="service-image-fixture"]').click();
  await page.locator('#packageTitle').fill('Revised synthetic service');
  // The browser route is intercepted; no image or data is sent to storage.
  await expect(page.locator('#imageFileInput')).toBeEnabled();
  await expect(page.locator('#serviceImagePolicy')).toContainText('PNG');
  await page.locator('#imageFileInput').setInputFiles({
    name: 'unsupported.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('inert unsupported fixture'),
  });
  await expect(page.locator('#serviceImageSelectionStatus')).toContainText('Select PNG');
  await expect(page.locator('#serviceImageKeepBtn')).toHaveText('Keep image unchanged');
  await expect(page.locator('#previewImage')).toHaveAttribute('src', oldImage);
  await page.locator('#savePackageBtn').click();
  expect([attachments, edits]).toEqual([0, 0]);
  await page.locator('#imageFileInput').setInputFiles({
    name: 'large.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(1025),
  });
  await expect(page.locator('#serviceImageSelectionStatus')).toContainText('no larger');
  await expect(page.locator('#previewImage')).toHaveAttribute('src', oldImage);
  await page.locator('#savePackageBtn').click();
  expect([attachments, edits]).toEqual([0, 0]);
  await page.locator('#imageFileInput').setInputFiles({
    name: 'fixture.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWMQ0LACAAC+AHMVlskJAAAAAElFTkSuQmCC', 'base64'),
  });
  await expect(page.locator('#imageUploadZone')).toHaveAttribute('aria-disabled', 'false');
  const previousPreview = page.locator('#previewImage');
  await expect(previousPreview).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect.poll(() => previousPreview.evaluate(image => image.naturalWidth)).toBe(1);
  const previousSrc = await previousPreview.getAttribute('src');
  await page.locator('#imageFileInput').setInputFiles({
    name: 'unsupported.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('inert replacement fixture'),
  });
  await expect(page.locator('#serviceImageKeepBtn')).toHaveText('Keep selected image');
  await expect(previousPreview).toHaveAttribute('src', previousSrc);
  await page.locator('#savePackageBtn').click();
  expect([attachments, edits]).toEqual([0, 0]);
  await page.locator('#serviceImageKeepBtn').click();
  await expect(page.locator('#serviceImageSelectionStatus')).toBeHidden();
  await expect(previousPreview).toHaveAttribute('src', previousSrc);
  await page.locator('#savePackageBtn').click();
  await expect(page.locator('.admin-toast-error').last()).toContainText(
    'Service change was not confirmed'
  );
  await expect(page.locator('#packageFormSection')).toBeVisible();
  await expect(page.locator('#packageTitle')).toHaveValue('Revised synthetic service');
  expect([attachments, edits]).toEqual([1, 0]);
  await page.locator('#savePackageBtn').click();
  await expect(page.locator('.admin-toast-error').last()).toContainText(
    'Service image saved, but other details were not confirmed'
  );
  await expect(page.locator('#packageTitle')).toHaveValue('Revised synthetic service');
  expect([attachments, edits]).toEqual([2, 1]);
  await page.locator('#savePackageBtn').click();
  await expect(page.locator('#packageFormSection')).toBeHidden();
  await expect(page.getByText('Revised synthetic service', { exact: true })).toBeVisible();
  expect([attachments, edits]).toEqual([2, 2]);
});

test('active-service dashboard destination requests the active population and offers the full list', async ({
  page,
}) => {
  const rows = [
    { id: 'live', title: 'Active fixture', approved: true, supplierId: 'synthetic' },
    {
      id: 'retired',
      title: 'Retired fixture',
      approved: true,
      status: 'retired',
      supplierId: 'synthetic',
    },
    { id: 'pending', title: 'Pending fixture', approved: false, supplierId: 'synthetic' },
  ];
  const requests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-packages')
      return route.fulfill({ path: 'public/admin-packages.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/packages') {
      const state = url.searchParams.get('state');
      requests.push(state);
      return route.fulfill({ json: { items: state === 'active' ? [rows[0]] : rows } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(origin + '/admin-packages?state=active');
  await expect(page.getByRole('heading', { name: 'Active Services', exact: true })).toBeVisible();
  await expect(page.getByText('Active fixture', { exact: true })).toBeVisible();
  await expect(page.getByText('Retired fixture', { exact: true })).toHaveCount(0);
  expect(requests).toEqual(['active']);
  await page.getByRole('link', { name: 'Show all services' }).click();
  await expect(page.getByRole('heading', { name: 'All Services', exact: true })).toBeVisible();
  await expect(page.getByText('Retired fixture', { exact: true })).toBeVisible();
  expect(requests).toEqual(['active', null]);
});

test('linked service opens its exact editor and distinguishes missing from unavailable records', async ({
  page,
}) => {
  const supplier = { id: 'fixture-trade', name: 'Fixture trade' };
  const row = {
    id: 'exact-service',
    supplierId: supplier.id,
    title: 'Exact selected service',
    approved: false,
  };
  let unavailable = false;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-packages')
      return route.fulfill({ path: 'public/admin-packages.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/packages')
      return unavailable
        ? route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } })
        : route.fulfill({ json: { items: [row] } });
    if (url.pathname === '/api/admin/suppliers')
      return route.fulfill({ json: { items: [supplier] } });
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-packages?id=exact-service');
  await expect(page.locator('#packageFormSection')).toBeVisible();
  await expect(page.locator('#packageId')).toHaveValue(row.id);
  await expect(page.locator('#packageTitle')).toHaveValue(row.title);
  await expect(page.locator('#packageApproved')).not.toBeChecked();
  await page.goto(origin + '/admin-packages?id=removed-service');
  await expect(page.locator('#linkedServiceStatus')).toContainText('not found');
  await expect(page.locator('#packageFormSection')).toBeHidden();
  unavailable = true;
  await page.goto(origin + '/admin-packages?id=exact-service');
  await expect(page.locator('#linkedServiceStatus')).toContainText('could not be loaded');
  await expect(page.locator('#packageFormSection')).toBeHidden();
});

test('trade-specific services include legacy ownership and retain it in confirmed edits', async ({
  page,
}) => {
  const supplier = { id: 'fixture-trade', name: 'Fixture trade' };
  const rows = [
    {
      id: 'legacy-service',
      supplier_id: supplier.id,
      title: 'Legacy boiler service',
      description: 'Fixture',
      price: '£100',
      price_display: '£100',
      image: '/assets/images/placeholders/package-event.svg',
      approved: false,
      featured: false,
    },
    {
      id: 'new-service',
      supplierId: supplier.id,
      title: 'New boiler service',
      description: 'Fixture',
      price: '£100',
      price_display: '£100',
      image: '/assets/images/placeholders/package-event.svg',
      approved: false,
      featured: false,
    },
    { id: 'other-service', supplierId: 'other-trade', title: 'Other service', approved: false },
  ];
  const writes = [];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-packages')
      return route.fulfill({ path: 'public/admin-packages.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/packages' && req.method() === 'GET')
      return route.fulfill({ json: { items: rows } });
    if (url.pathname === '/api/admin/suppliers')
      return route.fulfill({ json: { items: [supplier] } });
    if (url.pathname === '/api/admin/packages/legacy-service' && req.method() === 'PUT') {
      const { supplierId, ...body } = req.postDataJSON();
      writes.push({ supplierId, body });
      Object.assign(rows[0], body, { price: body.price_display });
      return route.fulfill({
        json: { success: true, changed: true, outcome: 'changed', package: rows[0] },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-packages?supplierId=' + supplier.id);
  const list = page.locator('#packagesContainer');
  await expect(list).toContainText('Legacy boiler service');
  await expect(list).toContainText('New boiler service');
  await expect(list).not.toContainText('Other service');
  await list.locator('[data-action="editPackage"][data-id="legacy-service"]').click();
  await expect(page.locator('#supplierReadOnlyName')).toHaveText(supplier.name);
  await expect(page.locator('#supplierReadOnlyId')).toHaveValue(supplier.id);
  await page.locator('#packagePrice').fill('£125');
  await page.locator('#savePackageBtn').click();
  await expect(page.locator('#packageFormSection')).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].supplierId).toBe(supplier.id);
  expect(rows[0]).not.toHaveProperty('supplierId');
});

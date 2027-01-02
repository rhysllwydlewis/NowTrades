import { test, expect } from '@playwright/test';

const origin = 'https://admin-trade-evidence-fixture.test';
const id = 'trade-evidence-fixture';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/pages/admin-supplier-detail-init.js',
];
const pixel =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="#c88030"/></svg>';

test('trade photo previews use persisted local and remote variants and fall back only when unavailable', async ({
  page,
}) => {
  const photoRequests = [];
  const writes = [];
  const photos = [
    { url: '/uploads/suppliers/fixture.jpg', thumbnail: '/uploads/suppliers/thumb.jpg' },
    { url: 'https://image-fixture.invalid/remote.svg' },
    { url: '/api/photos/fixture-photo', thumbnail: '/uploads/suppliers/failed.jpg' },
    {
      url: '/uploads/suppliers/missing.jpg',
      large: 'https://untrusted-image-fixture.invalid/variant.svg',
    },
    { url: '//not-an-image-fixture.invalid/untrusted.jpg' },
  ];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.href === 'https://image-fixture.invalid/remote.svg') {
      photoRequests.push(url.href);
      return route.fulfill({ contentType: 'image/svg+xml', body: pixel });
    }
    if (url.hostname === 'untrusted-image-fixture.invalid') {
      photoRequests.push(url.href);
      return route.abort();
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-supplier-detail')
      return route.fulfill({ path: 'public/admin-supplier-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/suppliers/' + id)
      return route.fulfill({ json: { supplier: { id, name: 'Fixture trade' } } });
    if (url.pathname === '/api/admin/photos') return route.fulfill({ json: { photos } });
    if (url.pathname.startsWith('/uploads/') || url.pathname.startsWith('/api/photos/')) {
      photoRequests.push(url.pathname);
      if (url.pathname.includes('failed') || url.pathname.includes('missing'))
        return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: 'image/svg+xml', body: pixel });
    }
    return route.fulfill({ json: { items: [], packages: [], photos: [], reviews: [] } });
  });
  await page.goto(origin + '/admin-supplier-detail?id=' + id);
  await page.locator('[data-tab="photos"]').click();
  const gallery = page.locator('#photoGallery');
  await expect(gallery.locator('.photo-item')).toHaveCount(5);
  await expect(gallery.locator('img')).toHaveCount(3);
  await expect(gallery.getByText('Image unavailable', { exact: true })).toHaveCount(2);
  await expect
    .poll(() =>
      gallery
        .locator('img')
        .evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0))
    )
    .toBe(true);
  expect(photoRequests).toContain('/uploads/suppliers/thumb.jpg');
  expect(photoRequests).toContain('https://image-fixture.invalid/remote.svg');
  expect(photoRequests).toContain('/api/photos/fixture-photo');
  expect(photoRequests).toContain('/uploads/suppliers/failed.jpg');
  expect(photoRequests).not.toContain('/uploads/suppliers/fixture.jpg');
  expect(photoRequests).not.toContain('https://untrusted-image-fixture.invalid/variant.svg');
  expect(writes).toEqual([]);
  await expect(gallery.locator('[data-action="deletePhoto"]').first()).toHaveAttribute(
    'data-url',
    '/uploads/suppliers/fixture.jpg'
  );
});

test('trade review history reaches reviews 11 and 25 with accurate publication labels', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const states = ['approved', 'pending', 'rejected', 'disputed'];
  const rows = Array.from({ length: 25 }, (_, index) => ({
    id: `fixture-review-${index + 1}`,
    userName: `Fixture reviewer ${index + 1}`,
    rating: 4,
    comment: 'Synthetic review text',
    moderationState: states[index % 4],
    approved: states[index % 4] === 'approved',
    createdAt: '2027-01-01T00:00:00Z',
  }));
  let fail = false;
  const writes = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-supplier-detail')
      return route.fulfill({ path: 'public/admin-supplier-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/suppliers/' + id)
      return route.fulfill({ json: { supplier: { id, name: 'Fixture trade' } } });
    if (url.pathname === '/api/admin/reviews') {
      if (fail) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      const p = Number(url.searchParams.get('page'));
      return route.fulfill({
        json: {
          reviews: rows.slice((p - 1) * 10, p * 10),
          pagination: { page: p, total: 25, totalPages: 3, hasNext: p < 3, hasPrev: p > 1 },
        },
      });
    }
    return route.fulfill({ json: { items: [], packages: [], photos: [], reviews: [] } });
  });
  await page.goto(origin + '/admin-supplier-detail?id=' + id);
  await page.locator('[data-tab="reviews"]').click();
  const status = page.locator('#reviewsPageStatus');
  const list = page.locator('#reviewsList');
  await expect(status).toHaveText('Page 1 of 3 · 25 total');
  await expect(list.getByText('Approved · Published')).toHaveCount(3);
  await expect(list.getByText('Pending · Not published')).toHaveCount(3);
  await expect(list.getByText('Rejected · Not published')).toHaveCount(2);
  await expect(list.getByText('Disputed · Not published')).toHaveCount(2);
  await page.locator('#reviewsNext').click();
  await expect(status).toHaveText('Page 2 of 3 · 25 total');
  await expect(list.getByText('Fixture reviewer 11', { exact: true })).toBeVisible();
  await page.locator('#reviewsNext').click();
  await expect(status).toHaveText('Page 3 of 3 · 25 total');
  await expect(list.getByText('Fixture reviewer 25', { exact: true })).toBeVisible();
  await expect(page.locator('#reviewsNext')).toBeDisabled();
  await page.locator('#reviewsPrevious').click();
  await expect(status).toHaveText('Page 2 of 3 · 25 total');
  fail = true;
  await page.locator('#reviewsRefresh').click();
  await expect(status).toHaveText('Review history unavailable');
  await expect(list.getByText('Fixture reviewer 11', { exact: true })).toHaveCount(0);
  fail = false;
  await page.locator('#reviewsRefresh').click();
  await expect(status).toHaveText('Page 2 of 3 · 25 total');
  expect(writes).toEqual([]);
});

test('trade detail reads only active evidence panels, coalesces repeated activation and retries current failures', async ({
  page,
}) => {
  const reads = { packages: 0, photos: 0, reviews: 0 };
  const writes = [];
  let headerUnavailable = false;
  let releaseServices;
  const servicesPending = new Promise(resolve => {
    releaseServices = resolve;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-supplier-detail')
      return route.fulfill({ path: 'public/admin-supplier-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/suppliers/' + id) {
      return headerUnavailable
        ? route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } })
        : route.fulfill({ json: { supplier: { id, name: 'Confirmed fixture trade' } } });
    }
    if (url.pathname === '/api/admin/packages') {
      expect(url.searchParams.get('supplierId')).toBe(id);
      reads.packages++;
      await servicesPending;
      return route.fulfill({ json: { items: [{ id: 'service-fixture', title: 'Fixture service', approved: true }] } });
    }
    if (url.pathname === '/api/admin/photos') {
      expect(url.searchParams.get('supplierId')).toBe(id);
      reads.photos++;
      if (reads.photos === 1) return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
      return route.fulfill({ json: { photos: [] } });
    }
    if (url.pathname === '/api/admin/reviews') {
      expect(url.searchParams.get('supplierId')).toBe(id);
      expect(url.searchParams.get('page')).toBe('1');
      expect(url.searchParams.get('perPage')).toBe('10');
      reads.reviews++;
      return route.fulfill({
        json: {
          reviews: [{
            id: 'review-fixture',
            userName: `Fixture reviewer ${reads.reviews}`,
            rating: 4,
            moderationState: 'approved',
            approved: true,
            createdAt: '2027-01-01T00:00:00Z',
          }],
          pagination: { page: 1, total: 1, totalPages: 1, hasPrev: false, hasNext: false },
        },
      });
    }
    return route.fulfill({ json: { items: [], photos: [], reviews: [] } });
  });

  const go = () => page.goto(origin + '/admin-supplier-detail?id=' + id);
  const tab = name => page.locator(`[data-tab="${name}"]`);
  const packageList = page.locator('#packageList');
  const gallery = page.locator('#photoGallery');
  const reviews = page.locator('#reviewsList');
  await go();
  await expect(page.locator('#supplierName')).toHaveText('Confirmed fixture trade');
  expect(reads).toEqual({ packages: 0, photos: 0, reviews: 0 });
  await tab('analytics').click();
  expect(reads).toEqual({ packages: 0, photos: 0, reviews: 0 });

  await tab('packages').click();
  await expect.poll(() => reads.packages).toBe(1);
  await expect(packageList).toHaveText('Loading services…');
  await tab('overview').click();
  await tab('packages').click();
  releaseServices();
  await expect(packageList).toContainText('Fixture service');
  expect(reads).toEqual({ packages: 1, photos: 0, reviews: 0 });
  await tab('overview').click();
  await tab('packages').click();
  await expect(packageList).toContainText('Fixture service');
  expect(reads.packages).toBe(1);

  await tab('photos').click();
  await expect(gallery).toContainText('Failed to load photos');
  expect(reads.photos).toBe(1);
  await tab('overview').click();
  await tab('photos').click();
  await expect(gallery).toContainText('No photos yet');
  expect(reads.photos).toBe(2);
  await tab('overview').click();
  await tab('photos').click();
  expect(reads.photos).toBe(2);

  await tab('reviews').click();
  await expect(reviews).toContainText('Fixture reviewer 1');
  await expect(reviews).toContainText('Published');
  await tab('overview').click();
  await tab('reviews').click();
  expect(reads.reviews).toBe(1);
  await page.locator('#reviewsRefresh').click();
  await expect(reviews).toContainText('Fixture reviewer 2');
  expect(reads).toEqual({ packages: 1, photos: 2, reviews: 2 });

  // A failed new header cannot trigger evidence reads from an unconfirmed trade.
  headerUnavailable = true;
  await go();
  await expect(page.locator('#supplierName')).toHaveText('Trade details unavailable');
  await tab('reviews').click();
  await expect(reviews).toHaveText('Trade details unavailable.');
  await expect(page.locator('#reviewsRefresh')).toBeDisabled();
  expect(reads).toEqual({ packages: 1, photos: 2, reviews: 2 });
  headerUnavailable = false;
  await page.locator('#retryLoadSupplierBtn').click();
  await expect(reviews).toContainText('Fixture reviewer 3');
  await expect(page.locator('#reviewsRefresh')).toBeEnabled();
  expect(reads).toEqual({ packages: 1, photos: 2, reviews: 3 });
  expect(writes).toEqual([]);
});

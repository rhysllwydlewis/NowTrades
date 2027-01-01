import { expect, test } from '@playwright/test';
const origin = 'https://media-search-race.test';
const scripts = ['/assets/js/utils/admin-media-dialog.js', '/assets/js/pages/admin-media-init.js'];
function photo(id) {
  return {
    id,
    alt: id,
    photographer: id,
    width: 600,
    height: 400,
    src: { medium: origin + '/fixture.svg', large: origin + '/fixture.svg' },
    url: origin + '/fixture.svg',
  };
}
function photos(id, page = 1, hasNext = false) {
  return {
    photos: [photo(id)],
    page,
    totalResults: hasNext ? 20 : 1,
    nextPage: hasNext ? 'fixture' : null,
  };
}
function video(id) {
  return {
    id,
    user: { name: id },
    width: 600,
    height: 400,
    duration: 5,
    image: origin + '/fixture.svg',
    url: origin + '/fixture.svg',
    video_files: [{ link: origin + '/fixture.svg', file_type: 'video/mp4' }],
  };
}
function deferred() {
  let release;
  const promise = new Promise(resolve => {
    release = resolve;
  });
  return { promise, release };
}
async function mount(page) {
  const plans = new Map();
  const calls = new Map();
  let assignments = 0;
  let writes = 0;
  await page.addInitScript(() => {
    window.fixtureSettled = {};
    window.AdminShared = {
      escapeHtml(value) {
        const div = document.createElement('div');
        div.textContent = value;
        return div.innerHTML;
      },
      api: async path => {
        try {
          const res = await fetch(path);
          if (!res.ok) throw Error('Fixture unavailable');
          return await res.json();
        } finally {
          // Next task runs after the actual page's async response continuation.
          setTimeout(() => {
            window.fixtureSettled[path] = (window.fixtureSettled[path] || 0) + 1;
          }, 0);
        }
      },
      showToast: () => {},
    };
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') {
      writes++;
      return route.abort();
    }
    const p = url.pathname;
    if (p === '/admin-media')
      return route.fulfill({ path: 'public/admin-media.html', contentType: 'text/html' });
    if (scripts.includes(p))
      return route.fulfill({ path: 'public' + p, contentType: 'application/javascript' });
    if (p.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (p.endsWith('.css')) return route.fulfill({ body: '', contentType: 'text/css' });
    if (p === '/fixture.svg')
      return route.fulfill({
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"/>',
        contentType: 'image/svg+xml',
      });
    if (p.endsWith('/status')) return route.fulfill({ json: { configured: true } });
    if (p.endsWith('/categories')) return route.fulfill({ json: { categories: [] } });
    let key = '';
    if (p.endsWith('/media-library')) key = 'assignments:' + ++assignments;
    else if (p.endsWith('/search'))
      key =
        (p.includes('/videos/') ? 'videos:' : 'photos:') +
        url.searchParams.get('q') +
        ':' +
        url.searchParams.get('page');
    else if (p.includes('/collection/')) key = 'collection:' + url.searchParams.get('page');
    else if (p.endsWith('/curated')) key = 'curated:' + url.searchParams.get('page');
    else if (p.endsWith('/popular')) key = 'popular:' + url.searchParams.get('page');
    if (!key) return route.fulfill({ json: {} });
    calls.set(key, (calls.get(key) || 0) + 1);
    const plan = plans.get(key);
    if (plan) {
      await plan.promise;
      await route.fulfill({ status: plan.status || 200, json: plan.json || {} });
      return;
    }
    if (key.startsWith('assignments:')) return route.fulfill({ json: { versions: {} } });
    if (key.startsWith('curated:')) return route.fulfill({ json: photos('curated') });
    if (key.startsWith('videos:') || key.startsWith('popular:'))
      return route.fulfill({
        json: { videos: [video(key)], page: Number(url.searchParams.get('page')), totalResults: 1 },
      });
    return route.fulfill({ json: photos(key) });
  });
  await page.goto(origin + '/admin-media');
  await expect(page.locator('#photoGrid')).toContainText('curated');
  const hold = (key, json, status = 200) => {
    const plan = { ...deferred(), json, status };
    plans.set(key, plan);
    return plan.release;
  };
  async function seen(key) {
    await expect.poll(() => calls.get(key) || 0).toBeGreaterThan(0);
  }
  async function search(q) {
    await page.locator('#searchInput').fill(q);
    await page.locator('#searchBtn').click();
  }
  async function settled(path, count = 1) {
    await expect
      .poll(() => page.evaluate(path => window.fixtureSettled[path] || 0, path))
      .toBeGreaterThanOrEqual(count);
  }
  return { hold, seen, settled, search, assignments: () => assignments, writes: () => writes };
}

test('older search success/failure never replaces newest grid or loading/failure state', async ({
  page,
}) => {
  const state = await mount(page);
  const older = state.hold('photos:plumber:1', photos('Old plumber'));
  await state.search('plumber');
  await state.seen('photos:plumber:1');
  await expect(page.locator('[data-action="assign"]')).toHaveCount(0);
  const newest = state.hold('photos:roofer:1', photos('New roofer'));
  await state.search('roofer');
  await state.seen('photos:roofer:1');
  newest();
  await expect(page.locator('#photoGrid')).toContainText('New roofer');
  await expect(page.locator('#resultsInfo')).toContainText('roofer');
  const olderResponse = page.waitForResponse(r => r.url().includes('q=plumber'));
  older();
  await olderResponse;
  await state.settled('/api/pexels/search?q=plumber&page=1&perPage=15');
  await expect(page.locator('#photoGrid')).not.toContainText('Old plumber');
  const oldFail = state.hold('photos:joiner:1', {}, 503);
  await state.search('joiner');
  await state.seen('photos:joiner:1');
  const latest = state.hold('photos:builder:1', photos('New builder'));
  await state.search('builder');
  await state.seen('photos:builder:1');
  const oldFailureResponse = page.waitForResponse(r => r.url().includes('q=joiner'));
  oldFail();
  await oldFailureResponse;
  await state.settled('/api/pexels/search?q=joiner&page=1&perPage=15');
  await expect(page.locator('#loadingState')).toBeVisible();
  await expect(page.locator('#errorState')).toBeHidden();
  latest();
  await expect(page.locator('#photoGrid')).toContainText('New builder');
  const olderSuccess = state.hold('photos:decorator:1', photos('Old decorator'));
  await state.search('decorator');
  await state.seen('photos:decorator:1');
  const failure = state.hold('photos:electrician:1', {}, 503);
  await state.search('electrician');
  await state.seen('photos:electrician:1');
  failure();
  await expect(page.locator('#errorState')).toContainText('Failed to search photos');
  await expect(page.locator('[data-action="assign"]')).toHaveCount(0);
  const oldSuccessResponse = page.waitForResponse(r => r.url().includes('q=decorator'));
  olderSuccess();
  await oldSuccessResponse;
  await state.settled('/api/pexels/search?q=decorator&page=1&perPage=15');
  await expect(page.locator('#errorState')).toBeVisible();
  await expect(page.locator('#photoGrid')).not.toContainText('Old decorator');
  await expect(page.locator('#pagination')).toBeHidden();
  expect(state.writes()).toBe(0);
});

test('media type and page transitions invalidate earlier requests and reject a mismatched page', async ({
  page,
}) => {
  const state = await mount(page);
  const oldPhoto = state.hold('photos:tiles:1', photos('Old tile photo'));
  const newVideo = state.hold('videos:tiles:1', {
    videos: [video('Tile video')],
    page: 1,
    totalResults: 20,
    nextPage: 'fixture',
  });
  await state.search('tiles');
  await state.seen('photos:tiles:1');
  await page.locator('#mediaTypeSelect').selectOption('videos');
  await state.seen('videos:tiles:1');
  newVideo();
  await expect(page.locator('#photoGrid')).toContainText('Tile video');
  const oldPhotoResponse = page.waitForResponse(r =>
    r.url().includes('/api/pexels/search?q=tiles')
  );
  oldPhoto();
  await oldPhotoResponse;
  await state.settled('/api/pexels/search?q=tiles&page=1&perPage=15');
  await expect(page.locator('#resultsInfo')).toContainText('videos');
  await expect(page.locator('#photoGrid')).not.toContainText('Old tile photo');
  const page2 = state.hold('videos:tiles:2', {
    videos: [video('Old second page')],
    page: 2,
    totalResults: 20,
  });
  await page.locator('#nextBtn').click();
  await state.seen('videos:tiles:2');
  await page.locator('#mediaTypeSelect').selectOption('photos');
  await expect(page.locator('#resultsInfo')).toContainText('photos');
  const oldPageResponse = page.waitForResponse(
    r => r.url().includes('/videos/search') && r.url().includes('page=2')
  );
  page2();
  await oldPageResponse;
  await state.settled('/api/pexels/videos/search?q=tiles&page=2&perPage=15');
  await expect(page.locator('#pageInfo')).toHaveText('Page 1');
  await expect(page.locator('#photoGrid')).not.toContainText('Old second page');
  const badPage = state.hold('photos:wrong:1', photos('Wrong page', 9));
  await state.search('wrong');
  await state.seen('photos:wrong:1');
  badPage();
  await expect(page.locator('#errorState')).toContainText('does not match the request');
  await expect(page.locator('[data-action="assign"]')).toHaveCount(0);
  expect(state.writes()).toBe(0);
});

test('late assignment badge read cannot overwrite latest results or badge source', async ({
  page,
}) => {
  const state = await mount(page);
  const assignmentKey = 'assignments:' + (state.assignments() + 1);
  const old = state.hold(assignmentKey, {
    versions: {
      v1: {
        selectedPexels: [{ type: 'photo', providerId: 'Old search', assignedTargets: ['hero'] }],
      },
    },
  });
  const older = state.hold('photos:old:1', photos('Old search'));
  await state.search('old');
  await state.seen('photos:old:1');
  older();
  await state.seen(assignmentKey);
  const newer = state.hold('photos:new:1', photos('New search'));
  await state.search('new');
  await state.seen('photos:new:1');
  newer();
  await expect(page.locator('#photoGrid')).toContainText('New search');
  const oldResponse = page.waitForResponse(r => r.url().endsWith('/media-library'));
  old();
  await oldResponse;
  await state.settled('/api/v1/admin/homepage/manager/media-library', 3);
  await expect(page.locator('#photoGrid')).not.toContainText('Old search');
  await expect(page.locator('.pexels-assignment-badges')).toHaveCount(0);
  expect(state.writes()).toBe(0);
});

test('curated, popular and collection mode switches keep only current cards', async ({ page }) => {
  const state = await mount(page);
  const popular = state.hold('popular:1', {
    videos: [video('Old popular')],
    page: 1,
    totalResults: 1,
  });
  await page.locator('#popularVideosBtn').click();
  await state.seen('popular:1');
  const collection = state.hold('collection:1', {
    media: [{ ...video('Old collection'), type: 'Video' }],
    page: 1,
    totalResults: 1,
  });
  await page.locator('#collectionIdInput').fill('fixture-collection');
  await page.locator('#collectionBtn').click();
  await state.seen('collection:1');
  collection();
  await expect(page.locator('#photoGrid')).toContainText('Old collection');
  await page.locator('#curatedBtn').click();
  await expect(page.locator('#photoGrid')).toContainText('curated');
  popular();
  await state.settled('/api/pexels/videos/popular?page=1&perPage=15');
  await expect(page.locator('#photoGrid')).toContainText('curated');
  await expect(page.locator('#photoGrid')).not.toContainText('Old popular');
  await expect(page.locator('#photoGrid')).not.toContainText('Old collection');
  expect(state.writes()).toBe(0);
});

test('successful malformed or wrong-type media responses never expose cards from the wrong context', async ({
  page,
}) => {
  const state = await mount(page);
  const wrong = state.hold('videos:crossed:1', photos('Wrong-type photo'));
  await page.locator('#mediaTypeSelect').selectOption('videos');
  await state.search('crossed');
  await state.seen('videos:crossed:1');
  wrong();
  await expect(page.locator('#errorState')).toBeVisible();
  await expect(page.locator('[data-action="assign"]')).toHaveCount(0);
  const invalid = state.hold('videos:malformed:1', { page: 1 });
  await state.search('malformed');
  await state.seen('videos:malformed:1');
  invalid();
  await expect(page.locator('#errorState')).toBeVisible();
  await expect(page.locator('#photoGrid')).not.toContainText('No media found');
  const ambiguous = state.hold('videos:duplicate:1', {
    page: 1,
    videos: [video('Same'), video('Same')],
  });
  await state.search('duplicate');
  await state.seen('videos:duplicate:1');
  ambiguous();
  await expect(page.locator('#errorState')).toContainText('could not be identified');
  await expect(page.locator('[data-action="assign"]')).toHaveCount(0);
  const empty = state.hold('videos:empty:1', { page: 1, videos: [], totalResults: 0 });
  await state.search('empty');
  await state.seen('videos:empty:1');
  empty();
  await expect(page.locator('#photoGrid')).toContainText('No media found');
  await expect(page.locator('#errorState')).toBeHidden();
  expect(state.writes()).toBe(0);
});

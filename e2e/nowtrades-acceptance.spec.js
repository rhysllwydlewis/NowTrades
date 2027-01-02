import { test, expect } from '@playwright/test';
import { postWithCsrf, cleanupBackendFixtures, createRunId, loginAs, seedBackendFixtures, E2E_HEADERS } from './helpers/backend-fixtures.js';
const backend = process.env.E2E_MODE === 'full';
const consent = async (context, baseURL) => {
  await context.addCookies([{ name:'eventflow_cookie_consent', value:'rejected', url:baseURL }]);
};
const paths = ['/', '/start', '/marketplace', '/public-calendar', '/faq', '/auth', '/suppliers', '/for-suppliers', '/guides'];
test.describe('NowTrades responsive public pages', () => {
  test.skip(backend, 'Static browser checks run in their own job');
  for (const width of [320,390,768,1440]) {
    test('public pages at '+width+'px', async ({page,context,baseURL}) => {
      test.setTimeout(90000);
      await consent(context,baseURL);
      await page.setViewportSize({width,height:900});
      await page.route(url => !url.href.startsWith(baseURL),route => route.abort());
      for (const path of paths) {
        const response = await page.goto(path,{waitUntil:'domcontentloaded'});
        expect(response?.ok(),path).toBeTruthy();
        await expect(page.locator('main').first(),path).toBeVisible();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow,path+' horizontal overflow').toBeLessThanOrEqual(4);
        const images = await page.locator('img[src^="/assets/nowtrades/"]').evaluateAll(imgs => imgs.map(i=>i.getAttribute('src')));
        for (const src of new Set(images)) expect((await page.request.get(src)).ok(),src).toBeTruthy();
      }
    });
  }

  test('the desktop More menu and complete footer remain usable with scripts disabled', async ({
    browser,
    baseURL,
  }) => {
    const noScript = await browser.newContext({
      baseURL, javaScriptEnabled: false, serviceWorkers: 'block',
      viewport: { width: 1440, height: 900 },
    });
    try {
      const localOrigin = new URL(baseURL).origin;
      await noScript.route('**/*', route =>
        new URL(route.request().url()).origin === localOrigin ? route.continue() : route.abort()
      );
      const page = await noScript.newPage();
      for (const source of ['/', '/articles/plan-a-kitchen-renovation', '/community/discussions']) {
        const response = await page.goto(source);
        expect(response?.ok(), source).toBeTruthy();
        const header = page.getByRole('navigation', { name: 'Main navigation', exact: true });
        const more = header.locator('details.ef-nav-more');
        await expect(header.getByRole('link', { name: 'Find Trades', exact: true })).toBeVisible();
        await expect(more.getByRole('link', { name: 'Trade Calendar', exact: true })).toBeHidden();
        await more.locator('summary').click();
        await expect(more).toHaveAttribute('open', '');
        await expect(more.getByRole('link', { name: 'Trade Calendar', exact: true })).toBeVisible();
        await expect(more.getByRole('link', { name: 'Help & FAQ', exact: true })).toHaveAttribute('href', '/faq');
        const footer = page.getByRole('contentinfo');
        if (source === '/') {
          await expect(footer.getByRole('link', { name: 'Report a problem' })).toHaveAttribute('href', '/legal#illegal-content');
          await expect(footer.getByRole('link', { name: 'Community', exact: true })).toHaveAttribute('href', '/community');
        } else {
          await expect(footer.getByRole('link', { name: 'Community Guidelines' })).toBeVisible();
        }
        await expect(footer.getByRole('link', { name: 'Data Rights' })).toHaveAttribute('href', '/data-rights');
        await expect(footer.getByRole('link', { name: 'VEXI', exact: true })).toBeVisible();
      }
      await page.getByRole('navigation', { name: 'Main navigation', exact: true })
        .getByRole('link', { name: 'Help & FAQ', exact: true }).click();
      await expect(page).toHaveURL(/\/faq$/);
    } finally {
      await noScript.close();
    }
  });
  test('homepage search passes trade and postcode',async ({page,context,baseURL})=>{
    await consent(context,baseURL);
    await page.goto('/');
    await page.locator('#nt-category').selectOption('Plumbing');
    await page.locator('#nt-location').fill('CF10 1AA');
    await page.locator('#nt-search button[type=submit]').click();
    await expect(page).toHaveURL(/\/suppliers\?/);
    const params=new URL(page.url()).searchParams;
    expect(params.get('category')).toBe('Plumbing');
    expect(params.get('postcode')).toBe('CF10 1AA');
  });
  test('marketplace and calendar expose new category selections',async ({page,context,baseURL})=>{
    await consent(context,baseURL);
    await page.goto('/marketplace');
    await expect(page.locator('#marketplace-filter-category option[value=tools]')).toBeAttached();
    await page.goto('/public-calendar');
    await expect(page.locator('#pc-filter-event-type option').filter({hasText:'Trade Show'})).toBeAttached();
  });
  test('guide search, article links and archived content boundary', async ({page,context,baseURL})=>{
    await consent(context,baseURL);
    await page.goto('/guides');
    await expect(page.locator('#guides-grid .guide-card')).toHaveCount(8);
    const links = await page.locator('#guides-grid .guide-card__cta').evaluateAll(els=>els.map(el=>el.getAttribute('href')));
    expect(new Set(links).size).toBe(8);
    await page.locator('#guides-search-input').fill('kitchen');
    await expect(page.locator('#guides-grid .guide-card')).toHaveCount(1);
    await page.locator('#guides-grid .guide-card__cta').click();
    await expect(page).toHaveURL(/\/articles\/plan-a-kitchen-renovation$/);
    await expect(page.locator('h1')).toHaveText('Plan a kitchen renovation');
    for (const link of links) {
      const response=await page.goto(link);
      expect(response?.ok(),link).toBeTruthy();
      await expect(page.locator('main article h1')).toBeVisible();
      const hero=page.locator('.nt-guide-hero');
      await expect(hero).toBeVisible();
      await expect.poll(()=>hero.evaluate(img=>img.complete && img.naturalWidth>0)).toBeTruthy();
    }
    const archived=await page.request.get('/articles/wedding-venue-selection-guide');
    expect(archived.status()).toBe(410);
    expect(archived.headers()['x-robots-tag']).toContain('noindex');
  });
  test('project form preserves signed-out draft and makes no write',async ({page,context,baseURL})=>{
    await consent(context,baseURL);
    let writes=0;
    await page.route('**/api/v1/auth/me',r=>r.fulfill({status:401,contentType:'application/json',body:'{}'}));
    await page.route('**/api/v1/me/plans',r=>{writes++;return r.fulfill({status:500,body:'{}'});});
    await page.goto('/start');
    await page.locator('#nt-name').fill('Kitchen refresh');
    await page.locator('#nt-type').selectOption('Carpentry');
    await page.locator('#nt-location').fill('Cardiff');
    await page.locator('#nt-save-project').click();
    await expect(page).toHaveURL(/\/auth\?/);
    expect(new URL(page.url()).searchParams.get('redirect')).toBe('/start');
    expect(writes).toBe(0);
    await page.goto('/start');
    await expect(page.locator('#nt-name')).toHaveValue('Kitchen refresh');
    await expect(page.locator('#nt-type')).toHaveValue('Carpentry');
  });
});
test.describe('NowTrades real backend acceptance @backend',()=>{
  test.skip(!backend,'Requires disposable database backend');
  const runId=createRunId('nt-acceptance');
  let fixtures;
  test.beforeAll(async({request})=>{fixtures=await seedBackendFixtures(request,runId);});
  test.afterAll(async({request})=>{await cleanupBackendFixtures(request,runId);});
  test('retired planner points a signed-in mobile customer to live planning help', async ({ page, context, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.customer);
    const retired = await postWithCsrf(page, '/api/v1/ai/plan', {});
    expect(retired.status()).toBe(410);
    expect(await retired.json()).toMatchObject({
      code: 'AI_PLANNER_RETIRED', plannerUrl: '/start', guidesUrl: '/guides',
    });
    await page.goto('/plan');
    const guidance = page.getByRole('region', { name: 'Help planning your project' });
    await guidance.getByRole('link', { name: 'Browse project guides' }).click();
    await expect(page.getByRole('heading', { name: 'Home Improvement Guides' })).toBeVisible();
    await page.goBack();
    await guidance.getByRole('link', { name: 'Start a project' }).click();
    await expect(page.getByRole('heading', { name: 'Plan your next home project' })).toBeVisible();
  });
  test('authenticated project form creates real persisted project',async({page,context,baseURL})=>{
    await consent(context,baseURL);
    await loginAs(page,fixtures.users.customer);
    await page.goto('/start');
    await page.locator('#nt-name').fill('NowTrades acceptance renovation');
    await page.locator('#nt-type').selectOption('Carpentry');
    await page.locator('#nt-location').fill('Cardiff');
    await page.locator('#nt-budget').fill('5000');
    await page.locator('#nt-save-project').click();
    await expect(page).toHaveURL(/\/dashboard\/customer/, {timeout:20000});
    const response=await page.request.get('/api/v1/me/plans');
    expect(response.ok()).toBeTruthy();
    const plans=(await response.json()).plans;
    const plan=plans.find(p=>p.name==='NowTrades acceptance renovation');
    expect(plan).toBeTruthy();
    expect(plan.eventType).toBe('Carpentry');
    expect(plan.location).toBe('Cardiff');
    expect(Number(plan.budget)).toBe(5000);
    await expect(page.locator('#wedding-website-dashboard-card')).toHaveCount(0);
  });
  test('mobile project schedule and notes persist to the selected project and load in a fresh session', async ({ page, context, browser, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.customer);
    const makeProject = async name => {
      const created = await postWithCsrf(page, '/api/v1/me/plans', { name, eventType: 'Carpentry' });
      expect(created.ok(), await created.text()).toBeTruthy();
      return (await created.json()).plan.id;
    };
    const unrelated = await makeProject('Do not change this project');
    const selected = await makeProject('Mobile kitchen refit');
    const url = '/timeline?plan=' + encodeURIComponent(selected);
    await page.goto(url);
    await expect(page.locator('#schedule-project')).toHaveValue(selected);
    await page.locator('#add-timeline-event').click();
    await page.locator('#event-title').fill('Measure kitchen units');
    await page.locator('#event-time').fill('2027-02-01T09:30');
    await page.locator('#event-category').selectOption('inspection');
    await page.locator('#event-form [type=submit]').click();
    await expect(page.locator('#schedule-status')).toContainText('Schedule saved to project.');

    await page.locator('#project-notes').fill('Confirm meter clearance with the joiner.');
    let failNotesOnce = true;
    await page.route('**/api/v1/me/plans/' + selected, route => {
      if (failNotesOnce && route.request().method() === 'PATCH' && route.request().postDataJSON().notes) {
        failNotesOnce = false;
        return route.fulfill({ status: 503, json: {} });
      }
      return route.continue();
    });
    await page.getByRole('button', { name: 'Save project notes' }).click();
    await expect(page.locator('#project-notes-status')).toContainText('Notes not saved.');
    await expect(page.locator('#project-notes')).toHaveValue('Confirm meter clearance with the joiner.');
    await page.getByRole('button', { name: 'Save project notes' }).click();
    await expect(page.locator('#project-notes-status')).toHaveText('Project notes saved.');

    const fresh = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      await consent(fresh, baseURL);
      const reader = await fresh.newPage();
      await loginAs(reader, fixtures.users.customer);
      await reader.goto(url);
      await expect(reader.getByText('Measure kitchen units', { exact: true })).toBeVisible();
      await expect(reader.locator('#project-notes')).toHaveValue('Confirm meter clearance with the joiner.');
      await test.info().attach('persisted-project', {
        body: await reader.screenshot(),
        contentType: 'image/png',
      });
      const plans = await reader.request.get('/api/v1/me/plans');
      expect(plans.ok()).toBeTruthy();
      const items = (await plans.json()).plans;
      expect(items.find(plan => plan.id === unrelated).timeline).toEqual([]);
      expect(items.find(plan => plan.id === unrelated).notes).toBeNull();
      expect(items.find(plan => plan.id === selected).timeline).toHaveLength(1);
      await reader.locator('[data-action="edit"]').click();
      await reader.locator('#event-title').fill('Confirm kitchen measurements');
      await reader.locator('#event-form [type=submit]').click();
      await expect(reader.locator('#schedule-status')).toContainText('Schedule saved to project.');
      await page.reload();
      await expect(page.getByText('Confirm kitchen measurements', { exact: true })).toBeVisible();
    } finally {
      await fresh.close();
    }
  });
  test('mobile trade website rejects an email, saves a bare domain as HTTPS and clears it publicly', async ({ page, context, browser, baseURL }) => {
    const profileRun = createRunId('nt-profile-site');
    const profile = await seedBackendFixtures(page.request, profileRun, { supplierTrade: true });
    const guestContext = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      await consent(context, baseURL);
      await consent(guestContext, baseURL);
      const blockExternal = route => route.abort();
      await context.route(url => url.origin !== new URL(baseURL).origin, blockExternal);
      await guestContext.route(url => url.origin !== new URL(baseURL).origin, blockExternal);
      page.setDefaultTimeout(8000);
      page.setDefaultNavigationTimeout(10000);
      await page.setViewportSize({ width: 375, height: 720 });
      await loginAs(page, profile.users.supplier);
      let releaseProfile;
      const profileCanLoad = new Promise(resolve => { releaseProfile = resolve; });
      let profileReadMustFail = true;
      await page.route('**/api/me/suppliers', async route => {
        await profileCanLoad;
        if (profileReadMustFail && route.request().method() === 'GET') {
          return route.fulfill({ status: 503, json: { error: 'Temporary profile read failure' } });
        }
        return route.continue();
      });
      const opener = page.locator('#toggle-profile-form');
      try {
        await page.goto('/dashboard/supplier', { waitUntil: 'domcontentloaded' });
        await expect(opener).toBeDisabled();
      } finally {
        releaseProfile();
      }
      const retryProfile = page.locator('#my-suppliers').getByRole('button', { name: 'Try again' });
      await expect(retryProfile).toBeVisible();
      await expect(opener).toBeDisabled();
      const recovered = page.waitForResponse(response =>
        response.request().method() === 'GET' && response.url().endsWith('/api/me/suppliers')
      );
      profileReadMustFail = false;
      await retryProfile.click();
      expect((await recovered).ok()).toBeTruthy();
      await expect(page).toHaveURL(/\/dashboard\/supplier$/);
      await expect(retryProfile).toHaveCount(0);
      await expect(opener).toBeEnabled();
      await opener.click();
      const editor = page.locator('#sdh-profile-dialog');
      const website = page.locator('#sup-website');
      await expect(editor).toBeVisible();
      await website.fill('hello@example.test');
      await page.locator('#sup-create').click();
      await expect(website).toHaveAttribute('aria-invalid', 'true');
      await expect(website).toBeFocused();
      await expect(page.locator('#sup-website-error')).toContainText('Please enter a valid website');
      const rejected = await page.request.patch('/api/v1/me/suppliers/' + profile.supplier.id, {
        data: { website: 'hello@example.test' },
      });
      expect(rejected.status()).toBe(400);

      const submitWebsite = async value => {
        await website.fill(value);
        const saved = page.waitForResponse(response =>
          response.request().method() === 'PATCH' && response.url().includes('/me/suppliers/')
        );
        await page.locator('#sup-create').click();
        const result = await saved;
        expect(result.ok(), await result.text()).toBeTruthy();
        await expect(editor).not.toBeVisible();
      };
      await submitWebsite('WWW.example.test:443/services');
      const visitor = await guestContext.newPage();
      await visitor.goto(profile.supplier.path, { waitUntil: 'domcontentloaded', timeout: 10000 });
      const publishedLink = visitor.getByRole('link', { name: 'Visit example.test in a new tab' });
      await expect(publishedLink).toHaveAttribute('href', 'https://www.example.test/services');
      await expect(publishedLink).toHaveAttribute('rel', /noopener.*noreferrer/);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('#toggle-profile-form').click();
      await expect(website).toHaveValue('https://www.example.test/services');
      await submitWebsite('');
      await visitor.reload({ waitUntil: 'domcontentloaded', timeout: 10000 });
      await expect(visitor.locator('#supplier-hero')).toContainText(profile.supplier.name);
      await expect(publishedLink).toHaveCount(0);
    } finally {
      await guestContext.close();
      await cleanupBackendFixtures(page.request, profileRun);
    }
  });
  test('trade private calendar entry is saved from the mobile dashboard', async ({ page, context, browser, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.supplier);
    await page.route('https://cdn.jsdelivr.net/npm/fullcalendar@*/index.global.min.js', route => route.abort());
    await page.goto('/dashboard/supplier');
    await page.locator('#sup-cal-add-entry-btn').click();
    await page.locator('#sup-cal-entry-title').fill('Measure cabinet openings');
    await page.locator('#sup-cal-entry-type').selectOption('appointment');
    const today = new Date().toISOString().slice(0, 10);
    await page.locator('#sup-cal-entry-date').fill(today);
    await page.locator('#sup-cal-entry-notes').fill('Remember the sample doors');
    const saved = page.waitForResponse(response =>
      response.url().endsWith('/api/me/calendar-entries') && response.request().method() === 'POST'
    );
    await page.locator('#sup-cal-entry-submit').click();
    const response = await saved;
    expect(response.ok(), await response.text()).toBeTruthy();
    const { entry } = await response.json();
    const fresh = await browser.newContext({
      baseURL, extraHTTPHeaders: E2E_HEADERS, viewport: { width: 375, height: 720 },
    });
    const customer = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      await expect(page.locator('#sup-cal-entry-form')).toBeHidden();
      await consent(fresh, baseURL);
      const reader = await fresh.newPage();
      await loginAs(reader, fixtures.users.supplier);
      await reader.route('https://cdn.jsdelivr.net/npm/fullcalendar@*/index.global.min.js', route => route.abort());
      await reader.goto('/dashboard/supplier');
      await reader.locator('#availability-calendar summary').click();
      const entries = reader.getByRole('list', { name: 'Private calendar entries' });
      await expect(entries.getByText('Measure cabinet openings', { exact: true })).toBeVisible();
      await entries.scrollIntoViewIfNeeded();
      await test.info().attach('persisted-private-calendar', {
        body: await reader.screenshot(),
        contentType: 'image/png',
      });
      const read = await reader.request.get('/api/v1/me/calendar-entries');
      expect(read.ok()).toBeTruthy();
      expect((await read.json()).entries).toContainEqual(expect.objectContaining({
        id: entry.id, title: 'Measure cabinet openings', description: 'Remember the sample doors',
      }));
      const customerPage = await customer.newPage();
      await loginAs(customerPage, fixtures.users.customer);
      const customerCalendar = await customerPage.request.get('/api/v1/me/calendar-entries');
      expect(customerCalendar.ok()).toBeTruthy();
      expect((await customerCalendar.json()).entries).not.toContainEqual(
        expect.objectContaining({ id: entry.id })
      );
      await entries.getByRole('button', { name: 'Delete entry: Measure cabinet openings' }).click();
      await reader.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(entries.getByText('Measure cabinet openings', { exact: true })).toHaveCount(0);
    } finally {
      await Promise.all([fresh.close(), customer.close()]);
      const removed = await page.request.delete('/api/v1/me/calendar-entries/' + entry.id);
      expect([200, 404]).toContain(removed.status());
    }
  });
  test('mobile quote retries the retained form and persists exactly one authenticated request', async ({ page, context, browser, baseURL }) => {
    const quoteRun = createRunId('nt-quote');
    const data = await seedBackendFixtures(page.request, quoteRun, { supplierTrade: true });
    try {
      await consent(context, baseURL);
      await page.setViewportSize({ width: 375, height: 720 });
      page.setDefaultTimeout(8000);
      await loginAs(page, data.users.customer);
      const keys = [];
      let committedStatus;
      let committedId;
      await page.route('**/api/v1/quote-requests', async route => {
        if (route.request().method() !== 'POST') return route.continue();
        keys.push(route.request().postDataJSON().idempotencyKey);
        if (keys.length === 1) {
          return route.fulfill({ status: 503, json: { error: 'Temporary save failure' } });
        }
        if (keys.length === 2) {
          const committed = await route.fetch();
          committedStatus = committed.status();
          committedId = (await committed.json()).data?.quoteRequestId;
          return route.fulfill({ status: 503, json: { error: 'Connection interrupted. Try again.' } });
        }
        return route.continue();
      });
      // Keep featured-card selection deterministic; quote writes, reads and notifications use
      // the real backend and verify the selected trade against the seeded database.
      await page.route(/\/api\/v2\/search\/suppliers\?/, route => route.fulfill({ json: {
        data: { results: [{
          id: data.supplier.id, name: data.supplier.name, category: 'Plumbing', approved: true,
          ownerUserId: data.users.supplier.id, publicProfilePath: data.supplier.path,
        }] },
      } }));
      await page.goto('/');
      await page.locator('#nt-featured article').filter({ hasText: data.supplier.name }).getByRole('button', { name: 'Request a quote' }).click();
      await page.locator('#quote-name').fill('Synthetic Quote Buyer');
      await page.locator('#quote-email').fill(data.users.customer.email);
      await page.locator('#quote-event-type').selectOption('Repair');
      await page.locator('#quote-location').fill('Cardiff');
      await page.locator('#quote-budget').selectOption('Flexible');
      await page.locator('#quote-notes').fill('Replace kitchen tap and isolator.');
      await page.locator('#quote-submit-btn').click();
      await expect(page.locator('.quote-error')).toContainText('Temporary save failure');
      await expect(page.locator('#quote-notes')).toHaveValue('Replace kitchen tap and isolator.');
      await page.locator('#quote-submit-btn').click();
      await expect(page.locator('.quote-error')).toContainText('Connection interrupted. Try again.');
      expect(committedStatus).toBe(200);
      expect(committedId).toBeTruthy();
      await expect(page.locator('#quote-notes')).toHaveValue('Replace kitchen tap and isolator.');
      await page.locator('#quote-submit-btn').click();
      await expect(page.locator('.quote-success')).toContainText('1 tradesperson');
      expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
      expect(keys).toEqual([keys[0], keys[0], keys[0]]);
      const quotes = await page.request.get('/api/v1/quote-requests');
      expect(quotes.ok()).toBeTruthy();
      const owned = (await quotes.json()).data.requests;
      expect(owned).toHaveLength(1);
      expect(owned[0]).toMatchObject({
        id: committedId, notes: 'Replace kitchen tap and isolator.',
        suppliers: [{ supplierId: data.supplier.id, category: 'Plumbing' }],
      });

      const trade = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
      try {
        const recipient = await trade.newPage();
        await loginAs(recipient, data.users.supplier);
        await expect.poll(async () => {
          const res = await recipient.request.get('/api/v1/notifications');
          if (!res.ok()) return 0;
          const { notifications } = await res.json();
          return notifications.filter(notification =>
            notification.title === 'New quote request from Synthetic Quote Buyer'
          ).length;
        }).toBe(1);
      } finally {
        await trade.close();
      }
    } finally {
      await cleanupBackendFixtures(page.request, quoteRun);
    }
  });
  test('mobile seller message retries a committed send without duplicating the message', async ({ page, context, browser, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.customer);
    // Exercise the supported inline composer when the optional floating compose module fails.
    await page.route('**/messenger/js/QuickComposeV4.js*', route => route.abort());
    const sends = [];
    let messageURL;
    let committedStatus;
    await page.route('**/api/v4/messenger/conversations/*/messages', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      messageURL = new URL(route.request().url()).pathname;
      sends.push(route.request().postDataJSON().clientMessageId);
      if (sends.length !== 1) return route.continue();
      const committed = await route.fetch();
      committedStatus = committed.status();
      // The first response is lost after the server has already accepted the write.
      return route.fulfill({ status: 503, json: { error: 'Connection interrupted. Try again.' } });
    });
    await page.goto('/marketplace?listing=' + encodeURIComponent(fixtures.marketplaceListing.id));
    await page.locator('.listing-message-toggle').click();
    const input = page.locator('.listing-inline-composer-input');
    const send = page.locator('.listing-inline-composer-send');
    await input.fill('Could I collect the drill on Saturday?');
    await send.click();
    await expect(page.locator('.listing-inline-composer-status')).toHaveText('Connection interrupted. Try again.');
    expect(committedStatus).toBeGreaterThanOrEqual(200);
    expect(committedStatus).toBeLessThan(300);
    await expect(input).toHaveValue('Could I collect the drill on Saturday?');
    await send.click();
    await expect(send).toHaveText('Go to Conversation');
    expect(sends).toHaveLength(2);
    expect(sends[0]).toBeTruthy();
    expect(sends[1]).toBe(sends[0]);

    const trade = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      const recipient = await trade.newPage();
      await loginAs(recipient, fixtures.users.supplier);
      const inbox = await recipient.request.get(messageURL);
      expect(inbox.ok(), await inbox.text()).toBeTruthy();
      const { messages } = await inbox.json();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ content: 'Could I collect the drill on Saturday?' });
    } finally {
      await trade.close();
    }
  });
  test('mobile marketplace seller creates, edits, marks sold and deletes a free listing', async ({ page, context, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.supplier);
    await page.goto('/supplier/marketplace-new-listing');
    await page.locator('#listing-title').fill('Free oak offcuts');
    await page.locator('#listing-description').fill('Several short lengths of oak for collection.');
    await page.locator('#listing-price').fill('0');
    await page.locator('#listing-category').selectOption('materials');
    await page.locator('#listing-condition').selectOption('good');
    const create = page.waitForResponse(response =>
      response.url().endsWith('/api/marketplace/listings') && response.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Publish Listing' }).click();
    const created = await create;
    expect(created.ok(), await created.text()).toBeTruthy();
    const { listing } = await created.json();
    const listingURL = '/api/v1/marketplace/my-listings/' + listing.id;
    try {
      await expect(page).toHaveURL(/\/my-marketplace-listings$/);
      const action = name => page.locator(`button[data-listing-action="${name}"][data-listing-id="${listing.id}"]`);
      let failLoad = true;
      await page.route('**' + listingURL, route => {
        if (failLoad && route.request().method() === 'GET') {
          failLoad = false;
          return route.fulfill({ status: 503, json: {} });
        }
        return route.continue();
      });
      await action('editListing').click();
      await expect(page.locator('#listing-load-status')).toContainText('Unable to load this listing');
      await expect(page.getByRole('button', { name: 'Publish Listing' })).toBeDisabled();
      await page.getByRole('button', { name: 'Retry loading listing' }).click();
      await expect(page.getByRole('heading', { name: 'Edit Listing' })).toBeVisible();
      await expect(page.locator('#listing-price')).toHaveValue('0');
      await page.locator('#listing-description').fill('Oak offcuts, including two long boards.');
      await page.getByRole('button', { name: 'Update Listing' }).click();
      await expect(page).toHaveURL(/\/my-marketplace-listings$/);
      const edited = await page.request.get(listingURL);
      expect(edited.ok()).toBeTruthy();
      expect((await edited.json()).listing).toMatchObject({
        price: 0, description: 'Oak offcuts, including two long boards.',
      });
      await action('markAsSold').click();
      await page.getByRole('dialog', { name: 'Mark as sold' }).getByRole('button', { name: 'Mark as sold' }).click();
      await expect(action('markAsSold')).toHaveCount(0);
      await page.getByRole('button', { name: 'Sold', exact: true }).click();
      await expect(action('editListing')).toBeVisible();
      const sold = await page.request.get(listingURL);
      expect((await sold.json()).listing.status).toBe('sold');
      await action('deleteListing').click();
      await page.getByRole('dialog', { name: 'Delete listing' }).getByRole('button', { name: 'Delete listing' }).click();
      await expect(action('deleteListing')).toHaveCount(0);
      expect((await page.request.get(listingURL)).status()).toBe(404);
    } finally {
      await page.request.delete('/api/v1/marketplace/listings/' + listing.id);
    }
  });
  test('mobile buyer opens a saved listing and can remove it after it sells', async ({ page, context, browser, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.customer);
    const sellerContext = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    const seller = await sellerContext.newPage();
    let id;
    try {
      await loginAs(seller, fixtures.users.supplier);
      const created = await postWithCsrf(seller, '/api/v1/marketplace/listings', {
        title: 'Workbench for collection', description: 'Solid bench with a hardwood top.',
        price: 35, category: 'tools', condition: 'good',
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      id = (await created.json()).listing.id;
      await page.goto('/marketplace');
      const card = page.locator(`.marketplace-item-card[data-listing-id="${id}"]`);
      await card.getByRole('button', { name: 'Save item', exact: true }).click();
      await expect(card.getByRole('button', { name: 'Unsave item' })).toHaveAttribute('aria-pressed', 'true');
      await page.goto('/my-marketplace-listings');
      await page.getByRole('button', { name: 'Saved Items' }).click();
      const savedCard = page.locator('.listing-card').filter({ hasText: 'Workbench for collection' });
      await savedCard.getByRole('link', { name: 'View in Marketplace' }).click();
      await expect(page.locator('#listing-detail-title')).toHaveText('Workbench for collection');

      const sold = await seller.request.put('/api/v1/marketplace/listings/' + id, {
        data: { status: 'sold' },
      });
      expect(sold.ok(), await sold.text()).toBeTruthy();
      await page.goto('/my-marketplace-listings');
      await page.getByRole('button', { name: 'Saved Items' }).click();
      await expect(savedCard.getByText('Sold', { exact: true })).toBeVisible();
      const savedResult = await page.request.get('/api/v1/marketplace/saved');
      expect((await savedResult.json()).savedItems.find(item => item.id === id).listing).toEqual({
        title: 'Workbench for collection', status: 'sold',
      });
      await expect(savedCard.getByRole('link', { name: 'View in Marketplace' })).toHaveCount(0);
      await savedCard.getByRole('button', { name: 'Remove Saved' }).click();
      await expect(savedCard).toHaveCount(0);
      const result = await page.request.get('/api/v1/marketplace/saved');
      expect((await result.json()).savedItems).not.toContainEqual(expect.objectContaining({ id }));
    } finally {
      if (id) {
        await page.request.delete('/api/v1/marketplace/saved/' + id);
        await seller.request.delete('/api/v1/marketplace/listings/' + id);
      }
      await sellerContext.close();
    }
  });
  test('mobile marketplace photo is published and can be removed after reopening the editor', async ({ page, context, browser, baseURL }) => {
    await consent(context, baseURL);
    await page.setViewportSize({ width: 375, height: 720 });
    await loginAs(page, fixtures.users.supplier);
    await page.goto('/supplier/marketplace-new-listing');
    await page.locator('#listing-title').fill('Bench vice with photo');
    await page.locator('#listing-description').fill('A small vice used for sorting materials.');
    await page.locator('#listing-price').fill('12.50');
    await page.locator('#listing-category').selectOption('tools');
    await page.locator('#listing-condition').selectOption('good');
    const photo = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ead9bf';
      ctx.fillRect(0, 0, 320, 240);
      ctx.fillStyle = '#1d4861';
      ctx.fillRect(48, 48, 224, 144);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const input = page.locator('#listing-images');
    const zone = page.locator('#image-upload-zone');
    await input.evaluate(element => {
      element.dataset.testClicks = '0';
      element.addEventListener('click', () => {
        element.dataset.testClicks = String(Number(element.dataset.testClicks) + 1);
      });
    });
    const file = { name: 'synthetic-vice.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') };
    let openCount = 0;
    page.on('filechooser', () => { openCount += 1; });
    const choose = async (activate, count) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), activate()]);
      await chooser.setFiles(file);
      const preview = page.getByRole('img', { name: 'Listing photo 1', exact: true });
      await expect(preview).toBeVisible();
      await expect.poll(() => preview.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
      await expect(input).toHaveAttribute('data-test-clicks', String(count));
      expect(openCount).toBe(count);
      await expect(input).toHaveValue('');
    };
    const removePreview = async () => {
      await page.getByRole('button', { name: 'Remove listing photo 1' }).click();
      await expect(page.locator('#listing-images-status')).toHaveText('No photos selected.');
    };
    await choose(() => zone.click(), 1);
    await removePreview();
    await choose(() => zone.press('Enter'), 2);
    await removePreview();
    await choose(() => zone.press('Space'), 3);
    const creation = page.waitForResponse(response =>
      response.url().endsWith('/api/marketplace/listings') && response.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Publish Listing' }).click();
    const created = await creation;
    expect(created.ok(), await created.text()).toBeTruthy();
    const { listing } = await created.json();
    try {
      await expect(page).toHaveURL(/\/my-marketplace-listings$/);
      const persisted = await page.request.get('/api/v1/marketplace/listings/' + listing.id);
      const { images } = (await persisted.json()).listing;
      expect(images).toHaveLength(1);
      const imageResponse = await page.request.get(images[0]);
      expect(imageResponse.ok()).toBeTruthy();
      expect(imageResponse.headers()['content-type']).toContain('image/');
      const guest = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
      try {
        await consent(guest, baseURL);
        const buyer = await guest.newPage();
        await buyer.goto('/marketplace?listing=' + encodeURIComponent(listing.id));
        await expect(buyer.locator('#listing-detail-title')).toHaveText('Bench vice with photo');
        const displayed = buyer.locator(`.listing-detail-main-image img[src="${images[0]}"]`);
        await expect(displayed).toBeVisible();
        await expect.poll(() => displayed.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
      } finally {
        await guest.close();
      }
      await page.goto('/supplier/marketplace-new-listing?edit=' + encodeURIComponent(listing.id));
      await expect(page.locator('.image-preview-item img')).toBeVisible();
      await expect(page.locator('.image-preview-item img')).toHaveAttribute('src', images[0]);
      // Another photo is attached after this editor has loaded its selection.
      const concurrentUpload = await page.request.post(
        '/api/v1/photos/upload/batch?type=marketplace&id=' + encodeURIComponent(listing.id),
        { multipart: { photos: { name: 'another-view.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') } } }
      );
      expect(concurrentUpload.ok(), await concurrentUpload.text()).toBeTruthy();
      const concurrentUrls = (await concurrentUpload.json()).urls;
      expect(concurrentUrls).toHaveLength(1);
      expect(concurrentUrls[0]).not.toBe(images[0]);
      await page.getByRole('button', { name: 'Remove listing photo 1' }).click();
      await expect(page.locator('.image-preview-item img')).toHaveCount(0);
      await page.getByRole('button', { name: 'Update Listing' }).click();
      await expect(page).toHaveURL(/\/my-marketplace-listings$/);
      const changed = await page.request.get('/api/v1/marketplace/listings/' + listing.id);
      expect((await changed.json()).listing.images).toEqual(concurrentUrls);
      await page.goto('/supplier/marketplace-new-listing?edit=' + encodeURIComponent(listing.id));
      await expect(page.getByRole('heading', { name: 'Edit Listing' })).toBeVisible();
      await expect(page.locator('.image-preview-item img')).toHaveAttribute('src', concurrentUrls[0]);
    } finally {
      await page.request.delete('/api/v1/marketplace/listings/' + listing.id);
    }
  });
  test('trade listing create, read, edit, delete through real API',async({page})=>{
    await loginAs(page,fixtures.users.supplier);
    const headers={...E2E_HEADERS,'x-csrf-token':'backend-e2e-csrf-token'};
    const created=await page.request.post('/api/v1/marketplace/listings',{headers,data:{title:'NowTrades acceptance tool',description:'Temporary test listing',price:25,category:'tools',condition:'good'}});
    expect(created.ok(),await created.text()).toBeTruthy();
    const id=(await created.json()).listing.id;
    try {
      const read=await page.request.get('/api/v1/marketplace/listings/'+id);
      expect(read.ok()).toBeTruthy();
      expect((await read.json()).listing.category).toBe('tools');
      const updated=await page.request.put('/api/v1/marketplace/listings/'+id,{headers,data:{category:'materials',price:30}});
      expect(updated.ok(),await updated.text()).toBeTruthy();
      const second=await page.request.get('/api/v1/marketplace/listings/'+id);
      expect((await second.json()).listing.category).toBe('materials');
    } finally {
      const removed=await page.request.delete('/api/v1/marketplace/listings/'+id,{headers});
      expect(removed.ok()).toBeTruthy();
    }
  });
});

test.describe('Compact directory search and pricing comparison @backend', () => {
  test.skip(!backend, 'Requires isolated backend server');
  for (const width of [320, 390, 412, 768, 1440]) {
    test(`directory guidance and pricing comparison are legible at ${width}px`, async ({ page, context, baseURL }) => {
      await consent(context, baseURL);
      await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/suppliers');
      const query = page.getByRole('combobox', { name: 'Search tradespeople' });
      await expect(query).toBeVisible();
      const input = await query.evaluate(node => {
        const css = getComputedStyle(node);
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.font = css.font;
        return { text: canvas.measureText(node.placeholder).width, available: node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) };
      });
      expect(input.text).toBeLessThanOrEqual(input.available + 1);

      await page.goto('/pricing');
      const wrap = page.locator('.comparison-table-wrapper');
      await expect(wrap).toBeVisible();
      const starter = wrap.getByRole('columnheader', { name: 'Starter', exact: true });
      const bounds = await wrap.boundingBox();
      const starterBounds = await starter.boundingBox();
      expect(starterBounds.x + starterBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      await expect(wrap.getByRole('columnheader', { name: 'Professional Plus', exact: true })).toBeVisible();
      if (width <= 640) {
        await expect(page.locator('.pricing-card').first().locator('.pricing-normally[hidden]')).toHaveCSS('display', 'none');
        await expect(page.locator('.pricing-card').first().locator('.pricing-savings[hidden]')).toHaveCSS('display', 'none');
        await wrap.focus();
        await page.keyboard.press('End');
        await wrap.evaluate(node => { node.scrollLeft = node.scrollWidth; });
        const right = await wrap.getByRole('columnheader', { name: 'Professional Plus', exact: true }).boundingBox();
        expect(right.x + right.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      }
    });
  }
});

test.describe('Short, legible authentication and trade directory controls @backend', () => {
  test.skip(!backend, 'Requires isolated backend server');

  // Keep the rendered 44px target; Chromium can report 43.999992px for a 44px box.
  // 0.0001px is far smaller than a layout subpixel, so a genuinely smaller target still fails.
  async function expectTouchHeight(control) {
    const box = await control.boundingBox();
    expect(box.height + 0.0001).toBeGreaterThanOrEqual(44);
  }

  test('opening mobile filters respects the next keyboard focus choice', async ({ page, context, baseURL }) => {
    const startTime = Date.now();
    await page.clock.install({ time: startTime });
    await consent(context, baseURL);
    await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto('/suppliers');
    await page.clock.pauseAt(startTime + 60_000);
    const toggle = page.locator('#sp-adv-toggle');
    const approved = page.getByRole('checkbox', { name: 'Show approved listings only' });
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await approved.focus();
    // Finish the opening transition after the person has chosen their next control.
    await page.clock.runFor(400);
    await expect(approved).toBeFocused();
    await page.keyboard.press('Space');
    await expect(approved).toBeChecked();
    await page.keyboard.press('Space');
    await expect(approved).not.toBeChecked();
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.press('Enter');
    await expect(page.locator('#filterDistance')).toBeFocused();
  });

  for (const width of [320, 390, 768, 1440]) {
    test(`auth, approved filter and trade support labels fit at ${width}px`, async ({ page, context, baseURL }) => {
      await consent(context, baseURL);
      await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
      await page.setViewportSize({ width, height: 900 });
      async function expectSingleLine(locator) {
        await expect(locator).toBeVisible();
        const layout = await locator.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = [...range.getClientRects()].filter(rect => rect.width > 1);
          return {
            text: node.textContent.trim(), lines: new Set(rects.map(rect => Math.round(rect.top))).size,
            left: Math.min(...rects.map(rect => rect.left)), right: Math.max(...rects.map(rect => rect.right)),
          };
        });
        expect(layout.lines, layout.text).toBe(1);
        expect(layout.left, layout.text).toBeGreaterThanOrEqual(0);
        expect(layout.right, layout.text).toBeLessThanOrEqual(width + 1);
      }
      await page.goto('/auth');
      const create = page.locator('#tab-create');
      await expectSingleLine(create);
      await expect(create).toHaveText('Create account');
      await expectTouchHeight(create);
      await create.click();
      await expect(create).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('heading', { name: 'Create your free account', exact: true })).toBeVisible();

      await page.goto('/suppliers');
      if (width <= 640) {
        await page.locator('#sp-adv-toggle').click();
        await expect(page.locator('#sp-adv-toggle')).toHaveAttribute('aria-expanded', 'true');
      }
      const approved = page.getByRole('checkbox', { name: 'Show approved listings only' });
      const label = page.locator('label[for="filterVerified"]');
      await expectSingleLine(label.locator('span'));
      await expect(label.locator('span')).toHaveText('Approved only');
      if (width <= 640) {
        await expectTouchHeight(label);
      }
      await approved.focus();
      await page.keyboard.press('Space');
      await expect(approved).toBeChecked();
      await page.keyboard.press('Space');
      await expect(approved).not.toBeChecked();

      await page.goto('/for-suppliers');
      const support = page.getByRole('link', { name: 'Contact trade support', exact: true });
      await expectSingleLine(support);
      await expect(support).toHaveAttribute('href', '/contact');
    });
  }
});

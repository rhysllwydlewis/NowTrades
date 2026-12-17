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
  test('trade private calendar entry is saved from the mobile dashboard', async ({ page, context, baseURL }) => {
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
    try {
      await expect(page.locator('#sup-cal-entry-form')).toBeHidden();
      await page.reload();
      await page.locator('#availability-calendar summary').click();
      const entries = page.getByRole('list', { name: 'Private calendar entries' });
      await expect(entries.getByText('Measure cabinet openings', { exact: true })).toBeVisible();
      const read = await page.request.get('/api/v1/me/calendar-entries');
      expect(read.ok()).toBeTruthy();
      expect((await read.json()).entries).toContainEqual(expect.objectContaining({
        id: entry.id, title: 'Measure cabinet openings', description: 'Remember the sample doors',
      }));
      await entries.getByRole('button', { name: 'Delete entry: Measure cabinet openings' }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(entries.getByText('Measure cabinet openings', { exact: true })).toHaveCount(0);
    } finally {
      const removed = await page.request.delete('/api/v1/me/calendar-entries/' + entry.id);
      expect([200, 404]).toContain(removed.status());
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

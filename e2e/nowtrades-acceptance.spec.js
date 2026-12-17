import { test, expect } from '@playwright/test';
import { cleanupBackendFixtures, createRunId, loginAs, seedBackendFixtures, E2E_HEADERS } from './helpers/backend-fixtures.js';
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
  test.skip(!backend,'Requires disposable MongoDB backend');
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

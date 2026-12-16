import {test,expect} from '@playwright/test';
test('homepage routes and category filters',async({page})=>{
 await page.route('**/api/v2/search/suppliers?**',r=>r.fulfill({json:{success:true,data:{results:[],pagination:{total:0,page:1,totalPages:1}}}}));
 await page.goto('/');
 await expect(page.getByRole('heading',{name:'Find local tradespeople, fast.'})).toBeVisible();
 await expect(page.locator('#nt-featured')).toContainText('No trade profiles');
 await expect(page.locator('[data-trade-category]')).toHaveCount(12);
 await page.locator('#nt-category').selectOption('Heating & Gas');
 await page.locator('#nt-location').fill('Cardiff');
 await page.locator('#nt-search button').click();
 await expect(page).toHaveURL(/\/suppliers\?category=Heating\+%26\+Gas&location=Cardiff/);
});
test('full postcode uses distance search',async({page})=>{
 await page.goto('/');
 await page.locator('#nt-location').fill('CF10 1AA');
 await page.locator('#nt-search button').click();
 await expect(page).toHaveURL(/postcode=CF10\+1AA&maxDistance=25&sort=distance/);
});
test('featured card uses canonical profile and opens real quote modal',async({page})=>{
 await page.route('**/api/v2/search/suppliers?**',r=>r.fulfill({json:{success:true,data:{results:[{id:'trade-test',approved:true,ownerUserId:'user-trade-test',name:'Test Plumbing',category:'Plumbing',location:'Cardiff',publicProfilePath:'/supplier/test-plumbing--0123456789abcdef',reviewCount:0}],pagination:{total:1,page:1,totalPages:1}}}}));
 await page.goto('/');
 await expect(page.locator('#nt-featured a', {hasText:'View profile'})).toHaveAttribute('href','/supplier/test-plumbing--0123456789abcdef');
 await page.locator('#nt-featured').getByRole('button',{name:'Request a quote'}).click();
 await expect(page.locator('#quote-request-modal')).toHaveClass(/open/);
 await expect(page.locator('#quote-event-type')).toBeVisible();
 await expect(page.locator('#quote-suppliers-list')).toContainText('Test Plumbing');
});
test('error state recovers without fake listings',async({page})=>{
 let fail=true;
 await page.route('**/api/v2/search/suppliers?**',r=>fail?r.fulfill({status:503,body:'unavailable'}):r.fulfill({json:{success:true,data:{results:[]}}}));
 await page.goto('/');
 await expect(page.locator('#nt-featured')).toContainText('couldn’t load');
 fail=false;
 await page.getByRole('button',{name:'Try again'}).click();
 await expect(page.locator('#nt-featured')).toContainText('No trade profiles');
});
test('mobile navigation and disclosure controls',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.goto('/');
 await page.locator('#ef-mobile-toggle').click();
 await expect(page.locator('#ef-mobile-menu')).toBeVisible();
 await expect(page.locator('#ef-mobile-menu').getByText('Find Trades',{exact:true})).toHaveAttribute('href','/suppliers');
 await page.keyboard.press('Escape');
 await page.locator('a[href="#listing-standards"]').click();
 await expect(page.locator('#listing-standards')).toHaveAttribute('open','');
});
test('an unresolved postcode does not show unrelated nationwide results',async({page})=>{
 await page.route('**/api/v2/search/suppliers?**',r=>r.fulfill({status:422,json:{success:false,code:'POSTCODE_UNRESOLVED'}}));
 await page.goto('/suppliers?postcode=ZZ99+9ZZ&maxDistance=25&sort=distance');
 await expect(page.getByRole('heading',{name:'Postcode not found'})).toBeVisible();
 await expect(page.locator('.sp-card')).toHaveCount(0);
});
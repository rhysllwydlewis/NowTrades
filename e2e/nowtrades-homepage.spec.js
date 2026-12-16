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
 await page.route('**/api/v2/search/suppliers?**',r=>r.fulfill({json:{success:true,data:{results:[{id:'trade-test',name:'Test Plumbing',category:'Plumbing',location:'Cardiff',publicProfilePath:'/supplier/test-plumbing--0123456789abcdef',reviewCount:0}],pagination:{total:1,page:1,totalPages:1}}}}));
 await page.goto('/');
 await expect(page.locator('#nt-featured a', {hasText:'View profile'})).toHaveAttribute('href','/supplier/test-plumbing--0123456789abcdef');
 await page.locator('#nt-featured').getByRole('button',{name:'Request a quote'}).click();
 await expect(page.locator('#quote-request-modal')).toHaveClass(/open/);
 await expect(page.locator('#quote-event-type')).toBeVisible();
 await expect(page.locator('#quote-suppliers-list')).toContainText('Test Plumbing');
});
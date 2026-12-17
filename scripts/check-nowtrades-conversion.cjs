'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkMarketplaceCategoryContract } = require('./check-marketplace-category-contract.cjs');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const keys = ['tools', 'materials', 'plumbing', 'electrical', 'garden', 'fixtures', 'workwear'];
const market = read('public/marketplace.html');
const listing = read('public/supplier/marketplace-new-listing.html');
const api = read('routes/marketplace.js');
const labels = read('public/assets/js/my-marketplace-listings.js');
for (const key of keys) {
  assert.ok(market.includes(`value="${key}"`), `${key} filter`);
  assert.ok(listing.includes(`value="${key}"`), `${key} listing`);
  assert.ok(labels.includes(`'${key}':`), `${key} listing label`);
}
assert.doesNotMatch(market, /Ivory Bridal Gown|Table Centrepieces|images\.unsplash\.com/);
const project = read('public/start.html');
assert.match(project, /id="nt-project-form"/);
assert.doesNotMatch(project, /start-wizard\.js|start-init\.js/);
const js = read('public/assets/js/pages/nowtrades-project.js');
assert.match(js, /\/api\/v1\/me\/plans/);
assert.match(js, /X-CSRF-Token/);
assert.match(js, /sessionStorage/);
assert.doesNotMatch(read('public/dashboard-customer.html'), /wedding-website-dashboard-card/);
assert.doesNotMatch(read('public/assets/js/pages/customer-dashboard-home.js'), /\/rsvp-summary/);
assert.match(read('routes/customer-dashboard.js'), /Request your first quote/);
const calendar = read('public/public-calendar.html');
const model = read('models/PublicCalendarEvent.js');
for (const name of [
  'Trade Show',
  'Training Course',
  'Product Demonstration',
  'Home Improvement Show',
  'Site Visit',
]) {
  assert.ok(calendar.includes(`<option>${name}</option>`));
  assert.ok(model.includes(`'${name}'`));
}
checkMarketplaceCategoryContract(api, keys)
  .then(() => console.log('NowTrades conversion contract checks passed.'))
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  });

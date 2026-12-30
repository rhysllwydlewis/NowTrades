'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkMarketplaceCategoryContract } = require('./check-marketplace-category-contract.cjs');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const categories = [
  ['tools', 'Tools & equipment'],
  ['materials', 'Building materials'],
  ['plumbing', 'Plumbing & heating'],
  ['electrical', 'Electrical supplies'],
  ['garden', 'Garden & landscaping'],
  ['fixtures', 'Fixtures & fittings'],
  ['workwear', 'Workwear & accessories'],
];
const keys = categories.map(([key]) => key);
assert.deepEqual(
  require('../utils/marketplaceCategories').ACTIVE_MARKETPLACE_CATEGORIES,
  keys,
  'Server public category policy must exactly match the seven trade categories'
);
const market = read('public/marketplace.html');
const listing = read('public/supplier/marketplace-new-listing.html');
const api = read('routes/marketplace.js');
const labels = read('public/assets/js/my-marketplace-listings.js');
function categoryOptions(html, id) {
  const select = html.match(new RegExp(`<select\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</select>`));
  assert.ok(select, `Missing ${id} select`);
  return Array.from(
    select[1].matchAll(/<option\s+value="([^"]*)"[^>]*>([^<]*)<\/option>/g),
    match => [match[1], match[2].trim().replaceAll('&amp;', '&')]
  ).filter(([value]) => value);
}
assert.deepEqual(
  categoryOptions(market, 'marketplace-filter-category'),
  categories,
  'Public filter options must match the active trade categories'
);
assert.deepEqual(
  categoryOptions(listing, 'listing-category'),
  categories,
  'New listing category options must match the active trade categories'
);
const categoryMap = labels.match(
  /function formatCategory\(category\)\s*\{\s*const map = \{([\s\S]*?)\};/
);
assert.ok(categoryMap, 'Missing listing category label map');
for (const [key, label] of categories) {
  // Formatter may choose quoted or bare property keys; the exact display
  // label and map membership are the contract, not JavaScript quote style.
  const entry = categoryMap[1].match(
    new RegExp(`^\\s*(?:'${key}'|"${key}"|${key})\\s*:\\s*['"]([^'"]+)['"],?\\s*$`, 'm')
  );
  assert.equal(entry?.[1], label, `${key} listing label`);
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

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync('public/' + file, 'utf8');
const dom = new JSDOM(read(process.argv[2]), {
  runScripts: 'outside-only',
  url: 'https://nowtrades.test/',
});
const { window: w } = dom;
const { document: d } = w;
const tick = () => new Promise(resolve => setImmediate(resolve));
async function run() {
  const form = d.querySelector('#nt-search');
  assert.equal(form.getAttribute('action'), '/suppliers');
  assert.equal(form.method, 'get');
  for (const field of ['location', 'category']) assert.ok(form.elements[field].labels.length);
  const categories = require('../../models/Supplier').VALID_CATEGORIES;
  assert.deepEqual(
    Array.from(form.elements.category.options, o => o.value).filter(Boolean),
    categories
  );
  assert.ok(d.querySelector('.nt-hero-art[aria-hidden="true"] img[alt=""][width][height]'));
  const quick = d.querySelectorAll('[data-quick-trade]');
  assert.equal(quick.length, 4);
  for (const item of quick) {
    assert.equal(item.pathname, '/suppliers');
    assert.equal(new URL(item.href).searchParams.get('category'), item.dataset.quickTrade);
    assert.ok(categories.includes(item.dataset.quickTrade));
  }
  for (const anchor of d.querySelectorAll('#launch-section a[href^="#"]'))
    assert.ok(d.getElementById(anchor.hash.slice(1)));
  const target = d.querySelector('#nt-featured');
  const business = {
    id: 'b1',
    name: 'Test & Co',
    ownerUserId: 'u1',
    approved: true,
    category: 'Plumbing',
    publicProfilePath: '/supplier/test--0000000000000001',
  };
  let calls = 0;
  w.fetch = async (url, options) => {
    assert.match(url, /^\/api\/v2\/search\/suppliers\?/);
    assert.equal(options.credentials, 'same-origin');
    if (!calls++) return { ok: false };
    return {
      ok: true,
      json: async () => ({
        data: {
          results: [
            business,
            business,
            { ...business, id: 'b2', isTest: true },
            { ...business, id: 'b3', approved: false },
            { ...business, id: 'b4', category: 'Venues' },
          ],
        },
      }),
    };
  };
  for (const file of ['utils/supplier-link', 'utils/category-link', 'pages/nowtrades-home'])
    w.eval(read('assets/js/' + file + '.js'));
  await tick();
  assert.match(target.textContent, /Try again/);
  target.querySelector('button').click();
  await tick();
  assert.equal(calls, 2);
  assert.equal(target.querySelectorAll('.nt-profile').length, 1);
  assert.equal(target.querySelector('a').pathname, business.publicProfilePath);
  const button = target.querySelector('button');
  assert.equal(button.type, 'button');
  button.click();
  assert.ok(target.querySelector('[role="alert"]'));
  const modal = d.createElement('div');
  modal.id = 'quote-request-modal';
  d.body.append(modal);
  const events = [];
  w.addEventListener('openQuoteRequestModal', event => events.push(event.detail.items[0]));
  button.click();
  assert.equal(events.length, 1);
  for (const field of ['id', 'name', 'category']) assert.equal(events[0][field], business[field]);
  form.elements.location.value = 'cf101aa';
  form.elements.location.dispatchEvent(new w.Event('input', { bubbles: true }));
  for (const item of quick)
    assert.equal(new URL(item.href).searchParams.get('postcode'), 'CF10 1AA');
  console.log('verified');
}
run().finally(() => w.close());

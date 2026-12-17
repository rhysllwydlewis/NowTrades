'use strict';

const fs = require('fs');
const { JSDOM } = require('jsdom');

async function runScenario() {
  const dom = new JSDOM(
    fs.readFileSync('public/supplier/marketplace-new-listing.html', 'utf8'),
    { runScripts: 'outside-only', url: 'http://localhost/supplier/marketplace-new-listing' }
  );
  dom.window.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ user: { id: 'usr_supplier', role: 'supplier' } }),
  });
  dom.window.eval(fs.readFileSync('public/assets/js/marketplace-new-listing.js', 'utf8'));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  const zone = dom.window.document.getElementById('image-upload-zone');
  const input = dom.window.document.getElementById('listing-images');
  let inputClicks = 0;
  input.addEventListener('click', () => {
    inputClicks += 1;
  });

  zone.click();
  const afterPointer = inputClicks;
  zone.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const afterKeyboard = inputClicks;
  zone.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, repeat: true }));
  const afterRepeat = inputClicks;
  dom.window.close();
  process.stdout.write(JSON.stringify({ afterPointer, afterKeyboard, afterRepeat }));
}

runScenario().catch(error => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exit(1);
});

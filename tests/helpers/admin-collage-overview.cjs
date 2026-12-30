'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Script } = require('node:vm');
const { JSDOM } = require('jsdom');

// Run jsdom in native Node rather than through Jest's CommonJS transformation.
async function run() {
  const overview = JSON.parse(fs.readFileSync(0, 'utf8'));
  const dom = new JSDOM(
    '<main id="adminManagementOverview" data-management-surface="media"></main>',
    { runScripts: 'outside-only', url: 'https://fixture.invalid/admin-media' }
  );
  try {
    dom.window.AdminShared = { api: async () => ({ overview }) };
    const script = fs.readFileSync(
      path.join(__dirname, '../../public/assets/js/pages/admin-management-overhaul.js'),
      'utf8'
    );
    new Script(script).runInContext(dom.getInternalVMContext());
    await new Promise(resolve => setImmediate(resolve));
    const document = dom.window.document;
    process.stdout.write(
      JSON.stringify(
        Array.from(document.querySelectorAll('.admin-ops-stat'), node => node.textContent)
      )
    );
  } finally {
    dom.window.close();
  }
}

run().catch(error => {
  process.stderr.write(error.message);
  process.exitCode = 1;
});

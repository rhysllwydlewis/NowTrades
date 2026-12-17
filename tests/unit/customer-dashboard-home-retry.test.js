'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('dashboard distinguishes plans failure from empty and restores keyboard focus after retry', () => {
  execFileSync(process.execPath, ['-e', String.raw`
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const { JSDOM } = require('jsdom');
    const html = fs.readFileSync('public/dashboard-customer.html', 'utf8');
    const { window } = new JSDOM(html, {
      runScripts: 'outside-only', url: 'https://nowtrades.test/dashboard/customer',
    });
    (async () => {
      window.eval(fs.readFileSync('public/assets/js/pages/customer-dashboard-home.js', 'utf8'));
      await new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
      const { document, CustomerDashboardHome: home } = window;
      const summary = document.getElementById('cdh-summary-grid');
      const steps = document.getElementById('cdh-steps-body');
      const primary = document.getElementById('cdh-next-action');
      const secondary = document.getElementById('cdh-secondary-action');
      assert.equal(summary.getAttribute('aria-busy'), 'true');
      assert.equal(steps.getAttribute('aria-busy'), 'true');
      window.fetch = async () => ({ ok: true, json: async () => ({
        milestones: [{ id: 'done', label: 'Plan complete', done: true }],
      }) });
      await home.render([{ id: 'project-1', name: 'Extension' }]);
      assert.equal(secondary.hidden, true);
      await home.render(null);
      assert.equal(primary.hidden, true);
      assert.equal(secondary.hidden, false);
      assert.equal(secondary.getAttribute('href'), '/suppliers');
      assert.equal(summary.getAttribute('aria-busy'), 'false');
      assert.match(steps.textContent, /Reload your project summary/);
      assert.equal(steps.querySelector('[data-retry-steps]'), null);

      const retry = summary.querySelector('[data-retry-steps]');
      let reloads = 0;
      document.addEventListener('cdh:reload', () => { reloads += 1; });
      retry.focus();
      retry.click();
      retry.click();
      assert.equal(reloads, 1);
      assert.equal(retry.disabled, true);
      assert.equal(document.activeElement.id, 'cdh-summary-title');
      assert.equal(summary.getAttribute('aria-busy'), 'true');
      await home.render([]);
      assert.equal(document.activeElement.id, 'cdh-summary-title');
      assert.equal(summary.getAttribute('aria-busy'), 'false');
      assert.equal(primary.textContent, 'Create your plan');

      window.fetch = async () => ({ ok: true, json: async () => ({
        milestones: [{ id: 'broken', label: '' }],
      }) });
      await home.render([]);
      assert.match(steps.textContent, /could not|went wrong/);
      assert.doesNotMatch(steps.innerHTML, /NaN/);
      const stepsRetry = steps.querySelector('[data-retry-steps]');
      stepsRetry.focus();
      stepsRetry.click();
      assert.equal(document.activeElement.id, 'cdh-steps-title');
      await home.render([]);
      assert.equal(document.activeElement, steps.querySelector('[data-retry-steps]'));
      document.activeElement.click();
      secondary.focus();
      await home.render([]);
      assert.equal(document.activeElement, secondary);
      window.close();
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.join(__dirname, '../..'), stdio: 'pipe' });
});

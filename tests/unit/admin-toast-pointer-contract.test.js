'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = file => readFileSync(path.join(root, file), 'utf8');

test('admin toasts are bottom-anchored and do not intercept unrelated actions', () => {
  const shared = read('public/assets/css/components.css');
  const admin = read('public/assets/css/admin-enhanced.css');

  // The two stylesheets are used together: shared toasts start at the top but
  // admin chooses a bottom edge. Reset the top inset so an empty stack is not
  // stretched across the page.
  expect(shared).toMatch(/\.toast-container\s*\{[^}]*\btop:/);
  expect(admin).toMatch(/\.toast-container\s*\{[^}]*\bbottom:/);
  expect(admin).toMatch(
    /\.has-admin-navbar \.toast-container\s*\{[^}]*top:\s*auto;[^}]*pointer-events:\s*none;/
  );
  expect(admin).toMatch(
    /\.has-admin-navbar \.toast-container \.toast :is\(button, a\[href\]\)\s*\{[^}]*pointer-events:\s*auto;/
  );
});

'use strict';

const { defineConfig, devices } = require('@playwright/test');

// The launcher provides an isolated origin and owner-private credentials.
// This config never starts a normal website server or retains credential-bearing
// screenshots, traces, videos, or machine-readable reports.
module.exports = defineConfig({
  testDir: '.',
  testMatch: 'exchange-local-preview.spec.js',
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

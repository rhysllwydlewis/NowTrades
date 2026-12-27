'use strict';

const { defineConfig, devices } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

// Fail if the dedicated suite is accidentally invoked without a prepared
// fixture. Even with tracing disabled, Playwright can save an error-context
// DOM snapshot. Keep that outside the ordinary CI test-results artifact.
const manifest = process.env.EXCHANGE_LOCAL_PREVIEW_MANIFEST;
if (!path.isAbsolute(manifest || '')) throw new Error('Private local fixture manifest required');
const manifestStat = fs.lstatSync(manifest);
const directory = path.dirname(manifest);
const directoryStat = fs.lstatSync(directory);
if (
  !manifestStat.isFile() ||
  !directoryStat.isDirectory() ||
  (process.platform !== 'win32' && ((manifestStat.mode | directoryStat.mode) & 0o077) !== 0)
) {
  throw new Error('Private fixture and owner-only directory required');
}
const outputDir = fs.mkdtempSync(path.join(directory, 'browser-results-'));
const executablePath = process.env.EXCHANGE_CHROMIUM_PATH;
if (executablePath && (!path.isAbsolute(executablePath) || !fs.statSync(executablePath).isFile())) {
  throw new Error('Local QA Chromium must be an existing absolute executable');
}

// The launcher provides an isolated origin and owner-private credentials.
// This config never starts a normal website server or retains credential-bearing
// screenshots, traces, videos, or machine-readable reports.
module.exports = defineConfig({
  testDir: '.',
  testMatch: 'exchange-local-preview.spec.js',
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir,
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(executablePath
          ? {
              launchOptions: {
                executablePath,
                args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-zygote'],
              },
            }
          : {}),
      },
    },
  ],
});

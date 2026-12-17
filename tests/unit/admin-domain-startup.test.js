'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('invalid ADMIN_DOMAINS prevents listening and database startup', () => {
  const root = path.join(__dirname, '../..');
  const child = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      PORT: '0',
      JWT_SECRET: 'fixture-only-token-for-startup-tests',
      ADMIN_DOMAINS: '*.example.invalid',
    },
    encoding: 'utf8',
    timeout: 12000,
  });
  const output = child.stdout + child.stderr;
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(1);
  expect(output).toContain('Invalid ADMIN_DOMAINS configuration');
  expect(output).toContain('Wildcards not allowed');
  expect(output).not.toContain('Validating database configuration');
  expect(output).not.toContain('Server: http://');
}, 15000);

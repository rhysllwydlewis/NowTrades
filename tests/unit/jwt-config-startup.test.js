'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const env = {
  PATH: process.env.PATH,
  NODE_ENV: 'test',
  PORT: '0',
  JWT_SECRET: 'synthetic-short-secret',
};

function run(args) {
  return spawnSync(process.execPath, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
}

test('the launcher exits nonzero without listening on a bad JWT configuration', () => {
  const child = run(['server.js']);
  const output = child.stdout + child.stderr;
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(1);
  expect(output).toContain('Invalid JWT_SECRET');
  expect(output).not.toContain('Starting server...');
  expect(output).not.toContain(env.JWT_SECRET);
}, 15000);

test('an Express importer can catch invalid JWT configuration without process termination', () => {
  const child = run(['-e', `
    try {
      require('./server');
      process.exitCode = 2;
    } catch (error) {
      if (error.message !== 'Invalid JWT_SECRET configuration') throw error;
      console.log('Importer retained control');
    }
  `]);
  const output = child.stdout + child.stderr;
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(0);
  expect(output).toContain('Importer retained control');
  expect(output).not.toContain('Starting server...');
  expect(output).not.toContain(env.JWT_SECRET);
}, 15000);

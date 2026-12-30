import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeDeploymentMetadata } from './write-deployment-metadata.mjs';

const railway = 'a'.repeat(40);
const render = 'b'.repeat(40);
const generic = 'c'.repeat(40);
const source = 'f'.repeat(40);

async function verifyFixture(env, expected, branch, forbidden = []) {
  const root = await mkdtemp(path.join(tmpdir(), 'nowtrades-deploy-meta-'));
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0' }));
    const logs = [];
    const metadata = await writeDeploymentMetadata({
      root,
      env,
      log: message => logs.push(message),
    });
    const persisted = JSON.parse(
      await readFile(path.join(root, 'public', 'deployment.json'), 'utf8')
    );
    assert.deepEqual(persisted, metadata);
    assert.equal(persisted.commit, expected);
    assert.equal(persisted.branch, branch);
    assert.ok(logs.every(log => !forbidden.some(value => log.includes(value))));
    assert.ok(forbidden.every(value => !JSON.stringify(persisted).includes(value)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('Railway precedence and Render deployed source metadata are exact', async () => {
  await verifyFixture(
    {
      RAILWAY_GIT_COMMIT_SHA: railway,
      RAILWAY_GIT_BRANCH: 'main',
      RENDER_GIT_COMMIT: render,
      RENDER_GIT_BRANCH: 'other',
      GIT_COMMIT_SHA: generic,
      SOURCE_COMMIT: source,
      POSTMARK_API_KEY: 'private-provider-token',
    },
    railway,
    'main',
    ['private-provider-token']
  );
  await verifyFixture(
    {
      RENDER_GIT_COMMIT: render,
      RENDER_GIT_BRANCH: 'nowtrades/demo-render',
      GIT_COMMIT_SHA: generic,
      SOURCE_COMMIT: source,
    },
    render,
    'nowtrades/demo-render'
  );
});

test('generic CI sources keep their existing precedence', async () => {
  await verifyFixture(
    { GIT_COMMIT_SHA: generic, GIT_BRANCH: 'ci', SOURCE_COMMIT: source },
    generic,
    'ci'
  );
  await verifyFixture({ SOURCE_COMMIT: source }, source, 'unknown');
  await verifyFixture({}, 'unknown', 'unknown');
});

test('invalid authoritative revisions fail closed and are not published or logged', async () => {
  for (const value of ['private-secret-commit', render + '\n', 'abc', 'A'.repeat(40)]) {
    await verifyFixture(
      { RENDER_GIT_COMMIT: value, GIT_COMMIT_SHA: generic },
      'unknown',
      'unknown',
      value === render + '\n' ? [] : [value]
    );
  }
});

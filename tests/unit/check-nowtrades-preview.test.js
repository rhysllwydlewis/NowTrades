/** @jest-environment node */
'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { checkPreview } = require('../../scripts/check-nowtrades-preview.cjs');

const approvedUrl = 'https://nowtrades-demo.onrender.com/api/ready';
const revision = 'a'.repeat(40);
const ready = {
  status: 'ok',
  mode: 'public-isolated-demo',
  database: 'postgresql',
  externalDatabase: true,
  revision,
};
const isolationHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
};

function mockResponse({
  data = ready,
  body = JSON.stringify(data),
  status = 200,
  headers = isolationHeaders,
  url = approvedUrl,
  redirected = false,
} = {}) {
  const response = new Response(body, { status, headers });
  Object.defineProperties(response, { url: { value: url }, redirected: { value: redirected } });
  return jest.fn().mockResolvedValue(response);
}

test('checks exactly the isolated preview with one credential-free read and no redirects', async () => {
  const request = mockResponse();
  await expect(checkPreview(revision, request)).resolves.toEqual({
    host: 'nowtrades-demo.onrender.com',
    revision,
    ready: true,
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(approvedUrl, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal: expect.any(AbortSignal),
  });
});

test.each([['main'], [undefined], ['A'.repeat(40)], [`${revision}\n`], [[revision]]])(
  'rejects an invalid expected revision before contacting the service: %j',
  async invalidRevision => {
    const request = mockResponse();
    await expect(checkPreview(invalidRevision, request)).rejects.toThrow(/full lowercase/);
    expect(request).not.toHaveBeenCalled();
  }
);

test.each([
  [
    'different verified revision',
    { data: { ...ready, revision: 'b'.repeat(40) } },
    /does not match/,
  ],
  [
    'absent revision',
    { data: { ...ready, revision: undefined } },
    /lacks a valid full Git revision/,
  ],
  ['short revision', { data: { ...ready, revision: 'abcdef' } }, /lacks a valid full Git revision/],
  ['production mode', { data: { ...ready, mode: 'production' } }, /contract/],
  ['incomplete readiness', { data: { ...ready, status: 'initializing' } }, /contract/],
  ['wrong database', { data: { ...ready, database: 'local' } }, /contract/],
  ['missing external database', { data: { ...ready, externalDatabase: false } }, /contract/],
  ['503', { status: 503 }, /HTTP 503/],
  ['other successful status', { status: 202 }, /HTTP 202/],
  ['JSON content type', { headers: { ...isolationHeaders, 'content-type': 'text/html' } }, /JSON/],
  [
    'noarchive absent',
    { headers: { ...isolationHeaders, 'x-robots-tag': 'noindex, nofollow' } },
    /noarchive/,
  ],
  [
    'not global',
    {
      headers: { ...isolationHeaders, 'x-robots-tag': 'example-bot: noindex, nofollow, noarchive' },
    },
    /global noindex/,
  ],
  [
    'no-store absent',
    { headers: { ...isolationHeaders, 'cache-control': 'private, max-age=0' } },
    /no-store/,
  ],
  [
    'referrer policy absent',
    { headers: { ...isolationHeaders, 'referrer-policy': '' } },
    /no-referrer/,
  ],
  [
    'referrer policy overridden',
    { headers: { ...isolationHeaders, 'referrer-policy': 'no-referrer, origin' } },
    /no-referrer/,
  ],
  ['wrong origin', { url: 'https://wrong.example.invalid/api/ready' }, /approved HTTPS/],
  ['wrong scheme', { url: approvedUrl.replace('https:', 'http:') }, /approved HTTPS/],
  ['wrong path', { url: approvedUrl.replace('ready', 'health') }, /approved HTTPS/],
  ['redirect back to preview', { redirected: true }, /approved HTTPS/],
])('fails closed for %s', async (_label, opts, expected) => {
  await expect(checkPreview(revision, mockResponse(opts))).rejects.toThrow(expected);
});

test('refuses network/redirect errors without repeating the request or returning remote diagnostics', async () => {
  const request = jest.fn().mockRejectedValue(new Error('unexpected remote diagnostic'));
  await expect(checkPreview(revision, request)).rejects.toThrow(
    /^Preview readiness request failed \(network, timeout or refused redirect\)$/
  );
  expect(request).toHaveBeenCalledTimes(1);
});

test('malformed JSON never returns the response body as error evidence', async () => {
  await expect(
    checkPreview(revision, mockResponse({ body: '{private body fragment' }))
  ).rejects.toThrow(/^Preview readiness returned malformed JSON$/);
});

test.each([[[]], [[revision, 'https://wrong.example.invalid']]])(
  'the CLI rejects missing arguments or a destination override: %j',
  args => {
    const cli = path.join(__dirname, '../../scripts/check-nowtrades-preview.cjs');
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      timeout: 3000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage: node scripts/check-nowtrades-preview.cjs');
  }
);

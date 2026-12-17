'use strict';
const { checkPreview } = require('../../scripts/check-nowtrades-preview.cjs');
const revision = 'a'.repeat(40);
const ready = {
  status: 'ok',
  mode: 'public-isolated-demo',
  database: 'postgresql',
  externalDatabase: true,
  revision,
};
function mockResponse({
  data = ready,
  status = 200,
  headers = {
    'content-type': 'application/json',
    'x-robots-tag': 'noindex, nofollow',
    'cache-control': 'no-store',
  },
} = {}) {
  return jest.fn().mockResolvedValue(new Response(JSON.stringify(data), { status, headers }));
}
test('checks exactly the isolated preview with a credential-free read and no redirects', async () => {
  const request = mockResponse();
  await expect(checkPreview(revision, request)).resolves.toEqual({
    host: 'nowtrades-demo.onrender.com',
    revision,
    ready: true,
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    'https://nowtrades-demo.onrender.com/api/ready',
    expect.objectContaining({
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
  );
});
test('rejects invalid expected revisions before contacting the service', async () => {
  const request = mockResponse();
  await expect(checkPreview('main', request)).rejects.toThrow(/full lowercase/);
  expect(request).not.toHaveBeenCalled();
});
test.each([
  [{ data: { ...ready, revision: 'b'.repeat(40) } }, /revision/],
  [{ data: { ...ready, revision: undefined } }, /revision/],
  [{ data: { ...ready, mode: 'production' } }, /contract/],
  [{ data: { ...ready, status: 'initializing' } }, /contract/],
  [{ data: { ...ready, database: 'local' } }, /contract/],
  [{ status: 503 }, /HTTP 503/],
  [{ headers: { 'content-type': 'text/html' } }, /JSON/],
  [{ headers: { 'content-type': 'application/json' } }, /noindex/],
])('fails closed for unexpected response %j', async (opts, error) => {
  await expect(checkPreview(revision, mockResponse(opts))).rejects.toThrow(error);
});

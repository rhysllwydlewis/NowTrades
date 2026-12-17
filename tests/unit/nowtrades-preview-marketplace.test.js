'use strict';

const { checkMarketplaceListing } = require('../../scripts/nowtrades-preview-marketplace.cjs');

function fixture(persistedPrice = 15, updateOk = true) {
  const headers = { cookie: 'synthetic' };
  const request = jest.fn(async (_url, options) => {
    if (options.method === 'POST')
      return { res: { ok: true }, body: { listing: { id: 'fixture' } } };
    if (options.method === 'PUT') return { res: { ok: updateOk, status: 500 } };
    return { res: { ok: true } };
  });
  const findListing = jest.fn().mockResolvedValue({ price: persistedPrice });
  return { headers, request, findListing };
}
const listings = '/api/v1/marketplace/listings';

test('creates, reads and updates the synthetic marketplace listing before verifying persistence and deleting it', async () => {
  const { headers, request, findListing } = fixture();
  await checkMarketplaceListing(request, headers, findListing);
  expect(request.mock.calls.map(([url, opts]) => [url, opts.method || 'GET'])).toEqual([
    [listings, 'POST'],
    [listings + '/fixture', 'GET'],
    [listings + '/fixture', 'PUT'],
    [listings + '/fixture', 'DELETE'],
  ]);
  expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ price: 12, category: 'tools' });
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ price: 15 });
  expect(findListing).toHaveBeenCalledWith('fixture');
  expect(request.mock.calls.every(([, opts]) => opts.headers === headers)).toBe(true);
});

test.each([
  [12, true, 'listing price update not persisted'],
  [15, false, 'update HTTP 500'],
])(
  'deletes the listing even after a failed smoke check (%s %s)',
  async (price, updateOk, message) => {
    const { headers, request, findListing } = fixture(price, updateOk);
    await expect(checkMarketplaceListing(request, headers, findListing)).rejects.toThrow(message);
    expect(request).toHaveBeenLastCalledWith(listings + '/fixture', { method: 'DELETE', headers });
  }
);

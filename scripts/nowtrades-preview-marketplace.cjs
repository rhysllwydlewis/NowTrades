'use strict';

const { checkWithCleanup } = require('./nowtrades-preview-readiness.cjs');

// This helper exercises the marketplace API. The caller supplies
// preview-scoped credentials and a read to verify persistence.
async function checkMarketplaceListing(request, requestHeaders, findListing) {
  const created = await request('/api/v1/marketplace/listings', {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify({
      title: 'Private preview automated listing',
      description: 'Fictional listing for a temporary verification check.',
      price: 12,
      category: 'tools',
      condition: 'good',
      images: [],
    }),
  });
  const id = created.body?.listing?.id;
  if (!created.res.ok || !id) throw Error(`create HTTP ${created.res.status}`);
  await checkWithCleanup(
    async () => {
      const response = await request(`/api/v1/marketplace/listings/${id}`, {
        headers: requestHeaders,
      });
      if (!response.res.ok) throw Error(`read HTTP ${response.res.status}`);
      const updated = await request(`/api/v1/marketplace/listings/${id}`, {
        method: 'PUT',
        headers: requestHeaders,
        body: JSON.stringify({ price: 15 }),
      });
      if (!updated.res.ok) throw Error(`update HTTP ${updated.res.status}`);
      const persisted = await findListing(id);
      if (persisted?.price !== 15) throw Error('listing price update not persisted');
    },
    async () => {
      const response = await request(`/api/v1/marketplace/listings/${id}`, {
        method: 'DELETE',
        headers: requestHeaders,
      });
      if (!response.res.ok) throw Error(`delete HTTP ${response.res.status}`);
    }
  );
}

module.exports = { checkMarketplaceListing };

'use strict';

const { checkWithCleanup } = require('./nowtrades-preview-readiness.cjs');

// This helper exercises the marketplace API. The caller supplies
// preview-scoped credentials and a read to verify persistence.
async function checkMarketplaceListing(request, h, findListing) {
  const x = await request('/api/v1/marketplace/listings', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({
      title: 'Private preview automated listing',
      description: 'Fictional listing for a temporary verification check.',
      price: 12,
      category: 'tools',
      condition: 'good',
      images: [],
    }),
  });
  const id = x.body?.listing?.id;
  if (!x.res.ok || !id) throw Error('create HTTP ' + x.res.status);
  await checkWithCleanup(
    async () => {
      const y = await request('/api/v1/marketplace/listings/' + id, { headers: h });
      if (!y.res.ok) throw Error('read HTTP ' + y.res.status);
      const z = await request('/api/v1/marketplace/listings/' + id, {
        method: 'PUT',
        headers: h,
        body: JSON.stringify({ price: 15 }),
      });
      if (!z.res.ok) throw Error('update HTTP ' + z.res.status);
      const persisted = await findListing(id);
      if (persisted?.price !== 15) throw Error('listing price update not persisted');
    },
    async () => {
      const y = await request('/api/v1/marketplace/listings/' + id, {
        method: 'DELETE',
        headers: h,
      });
      if (!y.res.ok) throw Error('delete HTTP ' + y.res.status);
    }
  );
}

module.exports = { checkMarketplaceListing };

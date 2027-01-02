'use strict';
(function () {
  function confirmedDecision(receipt, id, action) {
    if (!['approve', 'reject'].includes(action)) {
      return false;
    }
    const expectedStatus = action === 'approve' ? 'approved' : 'rejected';
    return (
      receipt?.success === true &&
      receipt.photo?.id === id &&
      receipt.photo.status === expectedStatus
    );
  }

  // An endpoint response alone is not a confirmed queue transition. Retain
  // completed responses separately, and only reselect still-held retry targets.
  function reconcile(rows, heldIds) {
    const known = Array.isArray(heldIds);
    const pending = new Set(heldIds || []);
    const results = rows.map(row => {
      if (row.outcome === 'receipt') {
        return { ...row, outcome: known && !pending.has(row.id) ? 'changed' : 'unconfirmed' };
      }
      return { ...row };
    });
    const retryIds = known
      ? results
          .filter(row => ['failed', 'unattempted'].includes(row.outcome) && pending.has(row.id))
          .map(row => row.id)
      : [];
    return { results, retryIds, refreshed: known };
  }

  function confirmedHeldIds(receipt) {
    if (
      receipt?.success !== true ||
      !Number.isSafeInteger(receipt.count) ||
      receipt.count < 0 ||
      !Array.isArray(receipt.photos) ||
      receipt.photos.length !== receipt.count
    ) {
      return null;
    }
    if (!receipt.photos.every(photo => photo?.status === 'pending')) {
      return null;
    }
    const ids = receipt.photos.map(photo => photo.id);
    return ids.every(id => typeof id === 'string' && id.trim()) &&
      new Set(ids).size === receipt.count
      ? ids
      : null;
  }

  const api = { confirmedDecision, reconcile, confirmedHeldIds };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    window.AdminPhotoBatchReceipts = api;
  }
})();

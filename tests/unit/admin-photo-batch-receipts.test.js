'use strict';

const {
  confirmedDecision,
  confirmedHeldIds,
  reconcile,
} = require('../../public/assets/js/utils/admin-photo-batch-receipts');

test('exact positive photo receipt requires matching id and outcome', () => {
  expect(
    confirmedDecision({ success: true, photo: { id: 'a', status: 'approved' } }, 'a', 'approve')
  ).toBe(true);
  expect(
    confirmedDecision({ success: true, photo: { id: 'b', status: 'approved' } }, 'a', 'approve')
  ).toBe(false);
  expect(
    confirmedDecision({ success: true, photo: { id: 'a', status: 'approved' } }, 'a', 'reject')
  ).toBe(false);
  expect(confirmedDecision({ success: true }, 'a', 'approve')).toBe(false);
  expect(
    confirmedDecision({ success: false, photo: { id: 'a', status: 'rejected' } }, 'a', 'reject')
  ).toBe(false);
});

test('held queue identity receipt distinguishes explicit empty, missing and contradictory data', () => {
  expect(confirmedHeldIds({ success: true, count: 0, photos: [] })).toEqual([]);
  expect(
    confirmedHeldIds({ success: true, count: 1, photos: [{ id: 'a', status: 'pending' }] })
  ).toEqual(['a']);
  for (const receipt of [
    { photos: [] },
    { success: true, count: 1, photos: [] },
    { success: true, count: 1, photos: [{}] },
    { success: true, count: 1, photos: [{ id: 'a', status: 'approved' }] },
    { success: true, count: 1, photos: [{ id: 'a' }] },
    {
      success: true,
      count: 2,
      photos: [
        { id: 'a', status: 'pending' },
        { id: 'a', status: 'pending' },
      ],
    },
  ]) {
    expect(confirmedHeldIds(receipt)).toBeNull();
  }
});

test('changed, failed and unattempted are separate; only still-held failed and unattempted retry', () => {
  const rows = [
    { id: 'a', outcome: 'receipt' },
    { id: 'b', outcome: 'failed' },
    { id: 'c', outcome: 'unattempted' },
  ];
  expect(reconcile(rows, ['b', 'c'])).toMatchObject({
    results: [
      { id: 'a', outcome: 'changed' },
      { id: 'b', outcome: 'failed' },
      { id: 'c', outcome: 'unattempted' },
    ],
    retryIds: ['b', 'c'],
    refreshed: true,
  });
  expect(reconcile(rows, ['a', 'b'])).toMatchObject({
    results: [
      { id: 'a', outcome: 'unconfirmed' },
      { id: 'b', outcome: 'failed' },
      { id: 'c', outcome: 'unattempted' },
    ],
    retryIds: ['b'],
    refreshed: true,
  });
  expect(reconcile(rows, null)).toMatchObject({ retryIds: [], refreshed: false });
});

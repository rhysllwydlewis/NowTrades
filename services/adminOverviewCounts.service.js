'use strict';

// Match the existing Overview queue population, without loading moderation
// entries, joining supplier profiles, or disclosing records to the browser.
const QUEUES = [
  ['photos', 'overviewPhotos', row => row.status === 'pending' && !row.approved && !row.rejected],
  ['reviews', 'overviewReviews', row => row.flagged && !row.approved && !row.rejected],
  ['reports', 'overviewReports', row => row.status === 'pending'],
  [
    'suppliers',
    'overviewSuppliers',
    row =>
      !row.verified &&
      (!row.verificationStatus ||
        ['pending', 'unverified', 'pending_review'].includes(row.verificationStatus)),
  ],
];

async function currentQueueCount(db, report, predicate) {
  try {
    const rows = await db.readAdminReportFields(report);
    if (
      !Array.isArray(rows) ||
      rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))
    ) {
      return null;
    }
    return rows.filter(predicate).length;
  } catch {
    return null;
  }
}

async function getOverviewQueueCounts(db) {
  const entries = await Promise.all(
    QUEUES.map(async ([key, report, predicate]) => [
      key,
      await currentQueueCount(db, report, predicate),
    ])
  );
  return Object.fromEntries(entries);
}

module.exports = { getOverviewQueueCounts };

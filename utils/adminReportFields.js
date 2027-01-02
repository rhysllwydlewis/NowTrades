'use strict';

// Internal reporting projections, never selected from request input. Include
// only fields needed by the existing count/lifecycle/entitlement semantics.
const REPORTS = Object.freeze({
  overviewPhotos: { collection: 'photos', fields: ['status', 'approved', 'rejected'] },
  overviewReviews: { collection: 'reviews', fields: ['flagged', 'approved', 'rejected'] },
  overviewReports: { collection: 'reports', fields: ['status'] },
  overviewSuppliers: { collection: 'suppliers', fields: ['verified', 'verificationStatus'] },
  platformUsers: { collection: 'users', fields: ['role', 'createdAt'] },
  platformPlans: { collection: 'plans', fields: ['createdAt'] },
  platformSuppliers: {
    collection: 'suppliers',
    fields: ['approved', 'verified', 'ownerUserId', 'isPro', 'proExpiresAt'],
    nested: { subscription: ['tier', 'status', 'grantedBy', 'grantedAt', 'endDate'] },
  },
  serviceEditor: {
    collection: 'packages',
    fields: [
      'id',
      'supplierId',
      'title',
      'description',
      'image',
      'price',
      'price_display',
      'approved',
      'featured',
      'isTest',
      'name',
      'businessName',
      'company',
      'slug',
      'deleted',
      'isDeleted',
      'deletedAt',
      'archivedAt',
      'paused',
      'suspended',
      'status',
      'verificationStatus',
      'ownershipStatus',
    ],
    nested: { acquisition: ['source'] },
  },
  platformServices: {
    collection: 'packages',
    fields: [
      'approved',
      'featured',
      'isTest',
      'name',
      'businessName',
      'company',
      'title',
      'slug',
      'deleted',
      'isDeleted',
      'deletedAt',
      'archivedAt',
      'paused',
      'suspended',
      'status',
      'verificationStatus',
      'ownershipStatus',
    ],
    nested: { acquisition: ['source'] },
  },
  platformSubscriptions: {
    collection: 'subscriptions',
    fields: [
      'userId',
      'status',
      'plan',
      'stripeSubscriptionId',
      'accessEndedForStripeSubscription',
      'trialEnd',
      'currentPeriodEnd',
      'updatedAt',
      'createdAt',
    ],
  },
});

function reportSpec(report) {
  if (!Object.hasOwn(REPORTS, report)) {
    throw new Error('Unsupported admin report projection');
  }
  return REPORTS[report];
}

function selectFields(record, fields) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return null;
  }
  return Object.fromEntries(
    fields.filter(field => Object.hasOwn(record, field)).map(field => [field, record[field]])
  );
}

function projectReportRows(report, rows) {
  const { fields, nested = {} } = reportSpec(report);
  if (!Array.isArray(rows)) {
    throw new Error('Admin report source unavailable');
  }
  return rows.map(row => {
    const projected = selectFields(row, fields);
    if (!projected) {
      return null;
    }
    for (const [key, childFields] of Object.entries(nested)) {
      if (Object.hasOwn(row, key)) {
        projected[key] = selectFields(row[key], childFields);
      }
    }
    return projected;
  });
}

module.exports = { reportSpec, projectReportRows };

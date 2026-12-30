'use strict';

const fs = require('fs');
const path = require('path');

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../../middleware/domain-admin', () => ({
  isOwnerEmail: email => email === 'owner@example.com',
}));
jest.mock('../../services/partnerService', () => ({
  softDeletePartnerByUserId: jest.fn(async () => true),
}));
jest.mock('../../services/catalogCache', () => ({ invalidate: jest.fn(async () => undefined) }));
jest.mock('../../cache', () => ({ delPattern: jest.fn(async () => undefined) }));

function matches(row, filter = {}) {
  return Object.keys(filter).every(key => {
    const expected = filter[key];
    const actual = row[key];
    if (expected && typeof expected === 'object' && Array.isArray(expected.$in)) {
      return expected.$in.includes(actual);
    }
    return actual === expected;
  });
}

function buildDb(seed = {}) {
  const data = {
    users: [],
    suppliers: [],
    packages: [],
    photos: [],
    supplierAnalytics: [],
    reviewRequests: [],
    supplier_enquiry_replies: [],
    supplier_enquiry_states: [],
    public_calendar_events: [],
    marketplace_listings: [],
    savedItems: [],
    shortlists: [],
    quoteRequests: [],
    enquiries: [],
    threads: [],
    messages: [],
    bookings: [],
    reviews: [],
    plans: [],
    settings: {},
    ...seed,
  };
  return {
    data,
    initializeDatabase: jest.fn(async () => undefined),
    read: jest.fn(async collection => data[collection] || []),
    find: jest.fn(async (collection, filter) =>
      (data[collection] || []).filter(row => matches(row, filter))
    ),
    findOne: jest.fn(
      async (collection, filter) =>
        (data[collection] || []).find(row => matches(row, filter)) || null
    ),
    deleteMany: jest.fn(async (collection, filter) => {
      const rows = data[collection] || [];
      const kept = rows.filter(row => !matches(row, filter));
      const removed = rows.length - kept.length;
      data[collection] = kept;
      return removed;
    }),
    updateMany: jest.fn(async (collection, filter, update) => {
      let changed = 0;
      for (const row of data[collection] || []) {
        if (matches(row, filter)) {
          Object.assign(row, update.$set || update);
          changed += 1;
        }
      }
      return changed;
    }),
    deleteOne: jest.fn(async (collection, filter) => {
      const rows = data[collection] || [];
      const realFilter = typeof filter === 'string' ? { id: filter } : filter;
      const index = rows.findIndex(row => matches(row, realFilter));
      if (index === -1) {
        return false;
      }
      rows.splice(index, 1);
      return true;
    }),
  };
}

describe('admin supplier maintenance hardening', () => {
  beforeEach(() => jest.resetModules());

  test('admin creation routes provision supplier profiles', () => {
    const adminV2 = fs.readFileSync(path.join(__dirname, '../../routes/admin-v2.js'), 'utf8');
    expect(adminV2).toContain("adminUpdates.role !== 'supplier'");
    expect(adminV2).toContain('await ensureSupplierProfileForUser({ ...user, ...adminUpdates })');
    expect(adminV2).toContain('SUPPLIER_PROFILE_PROVISIONING_FAILED');
  });

  test('admin role changes go through the dedicated account-type endpoint, not the generic edit-user PUT', () => {
    // See docs/ACCOUNT_TYPE_CONVERSION_PLAN.md §5.3: the generic PUT /users/:id
    // "edit any field" endpoint used to accept a raw `role` field and only ever
    // handled customer->supplier correctly (supplier->customer silently left
    // the linked listing live). Role changes now go exclusively through
    // POST /users/:id/account-type, backed by the shared
    // accountTypeConversion service, which handles both directions correctly.
    const adminUsers = fs.readFileSync(
      path.join(__dirname, '../../routes/admin-user-management.js'),
      'utf8'
    );
    expect(adminUsers).toContain("'/users/:id/account-type'");
    expect(adminUsers).toContain('accountTypeConversion.convertToSupplier');
    expect(adminUsers).toContain('accountTypeConversion.convertToCustomer');
    // Regression guard: the generic endpoint must not read or apply a role field.
    expect(adminUsers).toContain(
      'const { name, email, verified, marketingOptIn } = req.body || {};'
    );
    expect(adminUsers).not.toContain('setFields.role');
  });

  test('shared deletion service deletes supplier public data before user record', async () => {
    const db = buildDb({
      users: [{ id: 'usr_supplier', role: 'supplier', email: 'supplier@example.com' }],
      suppliers: [{ id: 'sup_1', ownerUserId: 'usr_supplier', approved: true }],
      packages: [{ id: 'pkg_1', supplierId: 'sup_1', approved: true }],
      photos: [{ id: 'photo_1', supplierId: 'sup_1' }],
      supplierAnalytics: [{ id: 'analytics_1', supplierId: 'sup_1' }],
      public_calendar_events: [{ id: 'cal_1', supplierId: 'sup_1' }],
      marketplace_listings: [{ id: 'listing_1', supplierId: 'sup_1' }],
      bookings: [{ id: 'book_1', supplierId: 'sup_1' }],
      supplier_enquiry_replies: [
        { id: 'rep_1', supplierId: 'sup_1' },
        { id: 'rep_other', supplierId: 'sup_other' },
      ],
      supplier_enquiry_states: [{ id: 'sup_1:qr_1', supplierId: 'sup_1' }],
    });
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));
    const { deleteUserAndOwnedData } = require('../../services/adminUserDeletion.service');

    const summary = await deleteUserAndOwnedData('usr_supplier', { id: 'admin_1', role: 'admin' });

    expect(summary).toMatchObject({
      deletedUser: true,
      deletedEnquiryReplies: 1,
      deletedEnquiryStates: 1,
      deletedSuppliers: 1,
      deletedPackages: 1,
      deletedPhotos: 1,
      deletedSupplierAnalytics: 1,
      deletedPublicCalendarEvents: 1,
      deletedMarketplaceListings: 1,
    });
    expect(db.data.users).toHaveLength(0);
    expect(db.data.suppliers).toHaveLength(0);
    expect(db.data.packages).toHaveLength(0);
    // Their replies and enquiry marks go with them; another supplier's stay.
    expect(db.data.supplier_enquiry_replies.map(r => r.id)).toEqual(['rep_other']);
    expect(db.data.supplier_enquiry_states).toHaveLength(0);
    expect(db.data.bookings[0]).toMatchObject({ supplierDeleted: true, supplierId: null });
    const userDeleteOrder =
      db.deleteOne.mock.invocationCallOrder[
        db.deleteOne.mock.calls.findIndex(call => call[0] === 'users')
      ];
    const supplierDeleteOrder =
      db.deleteMany.mock.invocationCallOrder[
        db.deleteMany.mock.calls.findIndex(call => call[0] === 'suppliers')
      ];
    expect(supplierDeleteOrder).toBeDefined();
    expect(userDeleteOrder).toBeGreaterThan(supplierDeleteOrder);
  });

  test('deleting a user also deletes the analytics events recorded under their user id', async () => {
    const db = buildDb({
      users: [{ id: 'usr_customer', role: 'customer', email: 'c@example.com' }],
      events: [
        { id: 'e1', type: 'profile_view', supplierId: 'sup_1', userId: 'usr_customer' },
        { id: 'e2', type: 'profile_view', supplierId: 'sup_2', userId: 'usr_customer' },
        { id: 'e3', type: 'profile_view', supplierId: 'sup_1', userId: 'someone_else' },
        { id: 'e4', type: 'profile_view', supplierId: 'sup_1', userId: null },
      ],
    });
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));
    const { deleteUserAndOwnedData } = require('../../services/adminUserDeletion.service');

    const summary = await deleteUserAndOwnedData('usr_customer', { id: 'admin_1', role: 'admin' });

    expect(summary.deletedEvents).toBe(2);
    expect(db.data.events.map(e => e.id)).toEqual(['e3', 'e4']);
  });

  test('admin-driven deletion finishes the billing handoff only after removing the user', async () => {
    const db = buildDb({
      users: [{ id: 'usr_supplier', role: 'supplier', email: 'supplier@example.com' }],
      suppliers: [{ id: 'sup_1', ownerUserId: 'usr_supplier', approved: true }],
    });
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));
    const cancelSubscriptionForAccountDeletion = jest.fn(async () => {});
    jest.doMock('../../services/subscriptionService', () => ({
      cancelSubscriptionForAccountDeletion,
    }));
    const { deleteUserAndOwnedData } = require('../../services/adminUserDeletion.service');

    const summary = await deleteUserAndOwnedData('usr_supplier', { id: 'admin_1', role: 'admin' });

    expect(cancelSubscriptionForAccountDeletion).toHaveBeenCalledWith(
      'usr_supplier',
      expect.objectContaining({ cases: [] })
    );
    const userDelete = db.deleteOne.mock.calls.findIndex(([name]) => name === 'users');
    expect(userDelete).toBeGreaterThanOrEqual(0);
    expect(db.deleteOne.mock.invocationCallOrder[userDelete]).toBeLessThan(
      cancelSubscriptionForAccountDeletion.mock.invocationCallOrder[0]
    );
    expect(summary.deletedUser).toBe(true);
    expect(db.data.users).toHaveLength(0);
  });

  test('admin deletion proceeds and reports a durably queued billing confirmation', async () => {
    const db = buildDb({
      users: [{ id: 'usr_supplier', role: 'supplier', email: 'supplier@example.com' }],
      suppliers: [],
    });
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));
    jest.doMock('../../services/subscriptionService', () => ({
      cancelSubscriptionForAccountDeletion: jest.fn(async () => ({ pending: 1 })),
    }));
    const { deleteUserAndOwnedData } = require('../../services/adminUserDeletion.service');

    const summary = await deleteUserAndOwnedData('usr_supplier', { id: 'admin_1', role: 'admin' });

    expect(summary.deletedUser).toBe(true);
    expect(summary.billingReconciliationPending).toBe(1);
  });

  test('a missing durable billing handoff stops deletion before the owned-data cascade', async () => {
    const db = buildDb({
      users: [{ id: 'usr_supplier', role: 'supplier', email: 'supplier@example.com' }],
      suppliers: [{ id: 'sup_1', ownerUserId: 'usr_supplier', approved: true }],
      subscriptions: [{ id: 'paid', userId: 'usr_supplier', stripeSubscriptionId: 'sub_fixture' }],
    });
    db.insertIfAbsent = jest.fn(async () => {
      throw new Error('fixture write failure');
    });
    jest.doMock('../../db-unified', () => db);
    jest.dontMock('../../services/subscriptionService');
    const { deleteUserAndOwnedData } = require('../../services/adminUserDeletion.service');
    await expect(
      deleteUserAndOwnedData('usr_supplier', { id: 'admin_1', role: 'admin' })
    ).rejects.toMatchObject({ code: 'BILLING_RECONCILIATION_UNAVAILABLE', status: 503 });
    expect(db.data.users).toHaveLength(1);
    expect(db.data.suppliers).toHaveLength(1);
    expect(db.deleteOne).not.toHaveBeenCalled();
    expect(db.deleteMany).not.toHaveBeenCalled();
  });

  test('a failed final account removal keeps its durable case unclaimed and never attempts provider cancellation', async () => {
    const db = buildDb({
      users: [{ id: 'usr_customer', role: 'customer', email: 'fixture@example.invalid' }],
      subscriptions: [
        {
          id: 'paid',
          userId: 'usr_customer',
          stripeSubscriptionId: 'sub_fixture',
          stripeCustomerId: 'cus_fixture',
        },
      ],
    });
    db.insertIfAbsent = jest.fn(async (name, _key, document) => {
      db.data[name] = [document];
      return { inserted: true, document };
    });
    db.deleteOne.mockResolvedValue(false);
    const cancelSubscriptionForAccountDeletion = jest.fn();
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../services/subscriptionService', () => ({
      cancelSubscriptionForAccountDeletion,
    }));
    const { deleteUserAndOwnedData } = require('../../services/adminUserDeletion.service');
    await expect(deleteUserAndOwnedData('usr_customer', null)).rejects.toThrow(
      'Failed to delete user'
    );
    expect(db.data.users).toHaveLength(1);
    expect(db.data.account_closure_billing[0]).toMatchObject({
      state: 'pending',
      reason: 'awaiting_local_closure',
      cancellationDispatched: false,
    });
    expect(cancelSubscriptionForAccountDeletion).not.toHaveBeenCalled();
  });

  test('orphan audit dry-run detects orphan supplier/package and preserves legacy unowned suppliers', async () => {
    const db = buildDb({
      users: [{ id: 'usr_live' }],
      suppliers: [
        { id: 'sup_orphan', ownerUserId: 'usr_deleted' },
        { id: 'sup_legacy', ownerUserId: null },
      ],
      packages: [{ id: 'pkg_orphan', supplierId: 'sup_missing', approved: true }],
    });
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const { auditOrphanedSupplierData } = require('../../scripts/audit-orphaned-supplier-data');

    const summary = await auditOrphanedSupplierData({ apply: false });

    expect(summary).toMatchObject({
      orphanSuppliers: 1,
      legacyUnownedSuppliers: 1,
      orphanPackages: 1,
      publicOrphanPackages: 1,
    });
    expect(db.data.suppliers).toHaveLength(2);
    expect(db.data.packages).toHaveLength(1);
  });

  test('orphan audit apply removes orphan public supplier/package data and invalidates caches', async () => {
    const db = buildDb({
      users: [],
      suppliers: [
        { id: 'sup_orphan', ownerUserId: 'usr_deleted' },
        { id: 'sup_legacy', ownerUserId: null },
      ],
      packages: [
        { id: 'pkg_1', supplierId: 'sup_orphan', approved: true },
        { id: 'pkg_2', supplierId: 'sup_missing', approved: true },
      ],
      photos: [{ id: 'photo_1', supplierId: 'sup_missing' }],
      supplierAnalytics: [{ id: 'a_1', supplierId: 'sup_missing' }],
    });
    jest.doMock('../../db-unified', () => db);
    jest.doMock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const catalogCache = require('../../services/catalogCache');
    const { auditOrphanedSupplierData } = require('../../scripts/audit-orphaned-supplier-data');

    const summary = await auditOrphanedSupplierData({
      apply: true,
      backend: { type: 'mongodb', connected: true, state: 'completed', error: null },
    });

    expect(summary.removedSuppliers).toBe(1);
    expect(summary.removedPackages).toBe(2);
    expect(summary.cacheInvalidated).toBe(true);
    expect(catalogCache.invalidate).toHaveBeenCalled();
    expect(db.data.suppliers).toEqual([{ id: 'sup_legacy', ownerUserId: null }]);
    expect(db.data.packages).toHaveLength(0);
  });
});

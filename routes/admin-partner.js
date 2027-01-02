/**
 * Admin Partner Routes
 * Admin-only endpoints for managing partner accounts, campaign reporting and credit adjustments
 *
 * Base path (mounted in routes/index.js): /api/admin/partners
 */

'use strict';

const express = require('express');
const logger = require('../utils/logger');
const dbUnified = require('../db-unified');
const { authRequired, roleRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { auditLog } = require('../middleware/audit');
const { AUDIT_ACTIONS } = require('../middleware/audit-actions');
const partnerService = require('../services/partnerService');
const { paginatePartnerRows, newestPartnerRows } = require('../utils/adminPartnerPaging');
const { runAdminCreditAdjustment } = require('../services/adminPartnerCreditAdjustment.service');

const router = express.Router();

// All routes require admin authentication
router.use(authRequired, roleRequired('admin'));

const REFERRAL_EARNING_TYPES = new Set([
  'REFERRAL_SIGNUP_BONUS',
  'PACKAGE_BONUS',
  'SUBSCRIPTION_BONUS',
  'FIRST_REVIEW_BONUS',
  'PROFILE_APPROVED_BONUS',
]);

function safeKey(value, fallback = 'direct_or_unknown') {
  const clean = String(value || '').trim();
  return clean || fallback;
}

/**
 * Group records by a key, in one pass.
 * @param {Array<Object>} records - Records to group
 * @param {Function} keyOf - Returns the group key for a record
 * @returns {Map<string, Array<Object>>} Records per key
 */
function groupBy(records, keyOf) {
  const groups = new Map();
  for (const record of records) {
    const key = keyOf(record);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(record);
  }
  return groups;
}

function startReportBucket(map, key, extras = {}) {
  if (!map.has(key)) {
    map.set(key, {
      key,
      referrals: 0,
      packageQualified: 0,
      subscriptionQualified: 0,
      firstReviewQualified: 0,
      pointsAwarded: 0,
      ...extras,
    });
  }
  return map.get(key);
}

function buildTxnIndex(transactions) {
  const index = new Map();
  transactions.forEach(txn => {
    if (!txn.partnerId || !txn.supplierUserId) {
      return;
    }
    const key = `${txn.partnerId}::${txn.supplierUserId}`;
    if (!index.has(key)) {
      index.set(key, []);
    }
    index.get(key).push(txn);
  });
  return index;
}

function referralTransactions(txnIndex, referral) {
  return txnIndex.get(`${referral.partnerId}::${referral.supplierUserId}`) || [];
}

function hasReferralTxn(txnIndex, referral, type) {
  return referralTransactions(txnIndex, referral).some(
    txn => txn.type === type && Number(txn.amount) > 0
  );
}

function pointsForReferral(txnIndex, referral) {
  return referralTransactions(txnIndex, referral)
    .filter(txn => REFERRAL_EARNING_TYPES.has(txn.type) && Number(txn.amount) > 0)
    .reduce((sum, txn) => sum + Number(txn.amount || 0), 0);
}

function qualificationFlags(txnIndex, referral) {
  return {
    packageQualified:
      Boolean(referral.packageQualified) || hasReferralTxn(txnIndex, referral, 'PACKAGE_BONUS'),
    subscriptionQualified:
      Boolean(referral.subscriptionQualified) ||
      hasReferralTxn(txnIndex, referral, 'SUBSCRIPTION_BONUS'),
    firstReviewQualified:
      Boolean(referral.firstReviewQualified) ||
      hasReferralTxn(txnIndex, referral, 'FIRST_REVIEW_BONUS'),
  };
}

// ─── List Partners ────────────────────────────────────────────────────────────

/**
 * GET /api/admin/partners
 * List all partners with user info and credit totals
 */
router.get('/', async (req, res) => {
  try {
    const { search, status } = req.query;
    // Everything the list needs is read once and grouped here. It used to query the credit
    // transactions and the referrals once per partner, which took seconds.
    const strict = { throwOnError: true, requireCurrent: true };
    const [partners, users, transactions, referrals] = await Promise.all([
      partnerService.listPartners({ status }, strict),
      dbUnified.read('users', strict),
      dbUnified.read('partner_credit_transactions', strict),
      dbUnified.read('partner_referrals', strict),
    ]);
    const usersById = new Map(users.map(user => [user.id, user]));
    const transactionsByPartner = groupBy(transactions, txn => txn.partnerId);
    const referralsByPartner = groupBy(referrals, referral => referral.partnerId);

    const enriched = [];
    for (const partner of partners) {
      // Legacy records without a real stored ID are visible but read-only.
      // Do not invent an identity or group unrelated unlinked credits/referrals.
      const identityAvailable = typeof partner.id === 'string' && partner.id.trim().length > 0;
      const user = usersById.get(partner.userId);
      const ledger = identityAvailable ? transactionsByPartner.get(partner.id) || [] : null;
      const balance = ledger ? partnerService.summariseBalance(ledger) : null;
      const partnerReferrals = identityAvailable ? referralsByPartner.get(partner.id) || [] : null;
      enriched.push({
        id: identityAvailable ? partner.id : null,
        identityAvailable,
        userId: partner.userId,
        refCode: partner.refCode,
        status: partner.status,
        createdAt: partner.createdAt,
        updatedAt: partner.updatedAt ?? null,
        user: user ? { name: user.name, email: user.email, company: user.company } : null,
        credits: balance
          ? {
              balance: balance.balance,
              totalEarned: balance.totalEarned,
              packageBonusTotal: balance.packageBonusTotal,
              subscriptionBonusTotal: balance.subscriptionBonusTotal,
            }
          : null,
        referralCount: partnerReferrals?.length ?? null,
        qualifiedCount:
          partnerReferrals?.filter(
            referral => referral.packageQualified || referral.subscriptionQualified
          ).length ?? null,
      });
    }

    // Apply name/email search after enrichment (requires user data)
    let list = enriched;
    // Exclude soft-deleted partners and any residual orphans (user deleted without soft-delete cascade)
    list = list.filter(p => p.status !== 'deleted' && p.user !== null);
    const query = String(search || '')
      .trim()
      .toLowerCase();
    if (query) {
      list = list.filter(p =>
        [p.refCode, p.id, p.user?.name, p.user?.email, p.user?.company].some(value =>
          String(value || '')
            .toLowerCase()
            .includes(query)
        )
      );
    }

    res.json({ items: list });
  } catch (err) {
    logger.error('Error listing partners:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Campaign Reporting ───────────────────────────────────────────────────────
// NOTE: Must sit before router.get('/:id') so the static path is not consumed.

/**
 * GET /api/admin/partners/campaign-report
 * Summarise partner referrals by UTM/campaign/source and partner.
 */
function campaignReportItem(referral, partner, partnerUser, supplierUser, txnIndex) {
  return {
    id: referral.id,
    partnerId: referral.partnerId,
    partnerRefCode: partner.refCode || null,
    partnerName: partnerUser ? partnerUser.name || partnerUser.email : 'Unknown partner',
    partnerEmail: partnerUser ? partnerUser.email : null,
    supplierUserId: referral.supplierUserId,
    supplierName: supplierUser ? supplierUser.name || supplierUser.email : 'Unknown supplier',
    supplierEmail: supplierUser ? supplierUser.email : null,
    supplierCompany: supplierUser ? supplierUser.company || null : null,
    source: safeKey(referral.source),
    medium: safeKey(referral.medium, 'unknown_medium'),
    campaign: safeKey(referral.campaign, 'direct_or_unknown'),
    content: safeKey(referral.content, ''),
    term: safeKey(referral.term, ''),
    ...qualificationFlags(txnIndex, referral),
    pointsAwarded: pointsForReferral(txnIndex, referral),
    supplierCreatedAt: referral.supplierCreatedAt,
    attributionExpiresAt: referral.attributionExpiresAt,
    createdAt: referral.createdAt,
  };
}

function campaignItemMatches(item, search) {
  return (
    !search ||
    [
      item.partnerName,
      item.partnerEmail,
      item.partnerRefCode,
      item.supplierName,
      item.supplierEmail,
      item.supplierCompany,
      item.source,
      item.medium,
      item.campaign,
      item.content,
      item.term,
    ].some(value =>
      String(value || '')
        .toLowerCase()
        .includes(search)
    )
  );
}

function campaignReportSummaries(items) {
  const byCampaign = new Map();
  const byPartner = new Map();
  for (const item of items) {
    const campaignBucket = startReportBucket(
      byCampaign,
      JSON.stringify([item.source, item.medium, item.campaign]),
      {
        source: item.source,
        medium: item.medium,
        campaign: item.campaign,
      }
    );
    const partnerBucket = startReportBucket(byPartner, item.partnerId || 'unknown_partner', {
      partnerId: item.partnerId,
      partnerRefCode: item.partnerRefCode,
      partnerName: item.partnerName,
      partnerEmail: item.partnerEmail,
    });
    for (const bucket of [campaignBucket, partnerBucket]) {
      bucket.referrals += 1;
      bucket.packageQualified += item.packageQualified ? 1 : 0;
      bucket.subscriptionQualified += item.subscriptionQualified ? 1 : 0;
      bucket.firstReviewQualified += item.firstReviewQualified ? 1 : 0;
      bucket.pointsAwarded += item.pointsAwarded;
    }
  }
  const sortBuckets = (a, b) =>
    b.referrals - a.referrals ||
    b.pointsAwarded - a.pointsAwarded ||
    String(a.key).localeCompare(String(b.key));
  return {
    campaignSummary: Array.from(byCampaign.values()).sort(sortBuckets),
    partnerSummary: Array.from(byPartner.values()).sort(sortBuckets),
  };
}

router.get('/campaign-report', async (req, res) => {
  try {
    const strict = { throwOnError: true, requireCurrent: true };
    const [referrals, partners, users, txns] = await Promise.all([
      dbUnified.read('partner_referrals', strict),
      dbUnified.read('partners', strict),
      dbUnified.read('users', strict),
      dbUnified.read('partner_credit_transactions', strict),
    ]);
    const txnIndex = buildTxnIndex(txns);
    const partnersById = new Map(partners.map(partner => [partner.id, partner]));
    const usersById = new Map(users.map(user => [user.id, user]));
    const search = String(req.query.search || '')
      .trim()
      .toLowerCase();
    const items = referrals
      .map(referral => {
        const partner = partnersById.get(referral.partnerId) || {};
        return campaignReportItem(
          referral,
          partner,
          usersById.get(partner.userId),
          usersById.get(referral.supplierUserId),
          txnIndex
        );
      })
      .filter(item => campaignItemMatches(item, search))
      .sort(newestPartnerRows(item => item.supplierCreatedAt || item.createdAt));
    const { campaignSummary, partnerSummary } = campaignReportSummaries(items);
    const { items: pageItems, ...referralPage } = paginatePartnerRows(
      items,
      req.query.page,
      req.query.limit
    );
    const { items: campaignItems, ...campaignPage } = paginatePartnerRows(
      campaignSummary,
      req.query.campaignPage,
      25
    );
    const { items: partnerItems, ...partnerPage } = paginatePartnerRows(
      partnerSummary,
      req.query.partnerPage,
      25
    );
    res.json({
      ok: true,
      totals: {
        referrals: items.length,
        campaignCount: campaignSummary.length,
        partnerCount: partnerSummary.length,
        pointsAwarded: items.reduce((sum, item) => sum + item.pointsAwarded, 0),
        packageQualified: items.filter(item => item.packageQualified).length,
        subscriptionQualified: items.filter(item => item.subscriptionQualified).length,
        firstReviewQualified: items.filter(item => item.firstReviewQualified).length,
      },
      campaignSummary: campaignItems,
      partnerSummary: partnerItems,
      items: pageItems,
      pagination: { referrals: referralPage, campaigns: campaignPage, partners: partnerPage },
    });
  } catch (err) {
    logger.error('Error building partner campaign report:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Payout Requests ──────────────────────────────────────────────────────────
// NOTE: These routes MUST be defined before router.get('/:id') so that
// the static path segment "payout-requests" is not consumed by the /:id wildcard.

/**
 * GET /api/admin/partners/payout-requests
 * List all partner payout request tickets, newest first.
 * Optionally filter by status query param.
 */
router.get('/payout-requests', async (req, res) => {
  try {
    const { status } = req.query;
    const allTickets = await dbUnified.read('tickets');
    let payoutTickets = allTickets.filter(t => t.category === 'partner_payout');

    if (status) {
      payoutTickets = payoutTickets.filter(t => t.status === status);
    }

    // Enrich with partner user info
    const users = await dbUnified.read('users');
    const enriched = payoutTickets.map(t => {
      const user = users.find(u => u.id === t.senderId);
      return {
        id: t.id,
        partnerId: t.partnerId,
        partnerRefCode: t.partnerRefCode,
        payoutPoints: t.payoutPoints,
        payoutValueGbp: t.payoutValueGbp,
        payoutGiftCardType: t.payoutGiftCardType,
        status: t.status,
        subject: t.subject,
        message: t.message,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        partnerUser: user ? { name: user.name, email: user.email, company: user.company } : null,
        deletedUser: !user,
      };
    });

    enriched.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json({ items: enriched, total: enriched.length });
  } catch (err) {
    logger.error('Error listing payout requests:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /api/admin/partners/payout-requests/:ticketId/status
 * Update the status of a payout request ticket (open/in_progress/resolved/closed).
 */
router.patch('/payout-requests/:ticketId/status', csrfProtection, async (req, res) => {
  try {
    const { status } = req.body || {};
    const ALLOWED = ['open', 'in_progress', 'resolved', 'closed'];
    if (!ALLOWED.includes(status)) {
      return res.status(400).json({ error: `status must be one of: ${ALLOWED.join(', ')}` });
    }

    const allTickets = await dbUnified.read('tickets');
    const ticket = allTickets.find(
      t => t.id === req.params.ticketId && t.category === 'partner_payout'
    );
    if (!ticket) {
      return res.status(404).json({ error: 'Payout request ticket not found' });
    }

    const saved = await dbUnified.updateOne(
      'tickets',
      { id: req.params.ticketId },
      { $set: { status, updatedAt: new Date().toISOString() } },
      { throwOnError: true }
    );
    if (!saved) {
      return res.status(500).json({ error: 'The status could not be saved. Please try again.' });
    }

    await auditLog({
      adminId: req.user.id,
      adminEmail: req.user.email,
      action: AUDIT_ACTIONS.PARTNER_PAYOUT_STATUS_CHANGED,
      targetType: 'partner_payout',
      targetId: req.params.ticketId,
      details: {
        partnerId: ticket.partnerId || null,
        from: ticket.status,
        to: status,
        payoutPoints: ticket.payoutPoints || null,
        payoutValueGbp: ticket.payoutValueGbp || null,
      },
    });
    return res.json({ ok: true, status });
  } catch (err) {
    logger.error('Error updating payout ticket status:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Partner Detail ───────────────────────────────────────────────────────────

/**
 * GET /api/admin/partners/:id
 * Get full detail for a partner including referrals and transactions
 */
router.get('/:id', async (req, res) => {
  try {
    const strict = { throwOnError: true, requireCurrent: true };
    const partner = await partnerService.getPartnerById(req.params.id, strict);
    if (!partner) {
      return res.status(404).json({ error: 'Partner not found' });
    }
    const [users, balance, referrals] = await Promise.all([
      dbUnified.read('users', strict),
      partnerService.getBalance(partner.id),
      partnerService.listReferralsByPartnerId(partner.id, strict),
    ]);
    const usersById = new Map(users.map(user => [user.id, user]));
    const user = usersById.get(partner.userId);
    const { items: transactions, ...transactionPage } = paginatePartnerRows(
      [...(balance.transactions || [])].sort(newestPartnerRows(item => item.createdAt)),
      req.query.transactionPage,
      20
    );
    const { items: referralRows, ...referralPage } = paginatePartnerRows(
      [...referrals].sort(newestPartnerRows(item => item.supplierCreatedAt || item.createdAt)),
      req.query.referralPage,
      20
    );
    const enrichedReferrals = referralRows.map(r => {
      const su = usersById.get(r.supplierUserId);
      return {
        ...r,
        supplierName: su ? su.name || su.email : 'Unknown',
        supplierEmail: su ? su.email : null,
        supplierCompany: su ? su.company || null : null,
      };
    });
    const baseUrl = process.env.BASE_URL || 'https://nowtrades.com';
    const refLink = `${baseUrl}/auth?ref=${partner.refCode}&role=supplier`;
    return res.json({
      partner: {
        ...partner,
        refLink,
        user: user ? { name: user.name, email: user.email, company: user.company } : null,
      },
      credits: { ...balance, transactions },
      referrals: enrichedReferrals,
      pagination: { transactions: transactionPage, referrals: referralPage },
    });
  } catch (err) {
    logger.error('Error fetching partner detail:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Enable / Disable Partner ─────────────────────────────────────────────────

/**
 * PATCH /api/admin/partners/:id/status
 * Enable or disable a partner account
 */
router.patch('/:id/status', csrfProtection, async (req, res) => {
  try {
    const { status } = req.body || {};
    if (status !== 'active' && status !== 'disabled') {
      return res.status(400).json({ error: 'status must be "active" or "disabled"' });
    }

    const strict = { throwOnError: true, requireCurrent: true };
    const result = await dbUnified.withTransaction(
      async () => {
        const partner = await partnerService.getPartnerById(req.params.id, strict);
        if (!partner) {
          return { status: 404, error: 'Partner not found' };
        }
        if (partner.status === 'deleted') {
          return { status: 400, error: 'Cannot change status of a deleted partner account' };
        }

        const { expectedStatus, expectedUpdatedAt } = req.body || {};
        if (
          (expectedStatus !== undefined && expectedStatus !== partner.status) ||
          (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (partner.updatedAt ?? null))
        ) {
          return { status: 409, error: 'Partner changed. Refresh and try again.' };
        }
        if (partner.status === status) {
          return {
            partnerId: partner.id,
            changed: false,
            status,
            updatedAt: partner.updatedAt ?? null,
          };
        }

        const saved = await partnerService.setPartnerStatus(req.params.id, status, partner);
        if (!saved || saved.id !== partner.id || saved.status !== status || !saved.updatedAt) {
          throw Object.assign(
            new Error('Partner status could not be confirmed. Refresh and try again.'),
            { status: 409 }
          );
        }
        const audit = await auditLog({
          adminId: req.user.id,
          adminEmail: req.user.email,
          action: AUDIT_ACTIONS.PARTNER_STATUS_CHANGED,
          targetType: 'partner',
          targetId: req.params.id,
          details: { refCode: partner.refCode, from: partner.status, to: status },
        });
        if (!audit) {
          throw Object.assign(
            new Error('Partner status audit could not be saved. No change was confirmed.'),
            { status: 503 }
          );
        }
        return {
          partnerId: saved.id,
          changed: true,
          status: saved.status,
          updatedAt: saved.updatedAt,
        };
      },
      { requireRollback: true, lockCollections: ['partners', 'audit_logs'] }
    );
    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ ok: true, ...result });
  } catch (err) {
    logger.error('Error updating partner status:', err);
    const status = [409, 503].includes(err.status) ? err.status : 500;
    return res
      .status(status)
      .json({ error: status === 500 ? 'Internal server error' : err.message });
  }
});

// ─── Manual Credit Adjustment ─────────────────────────────────────────────────

/**
 * POST /api/admin/partners/:id/credits
 * Apply a manual credit adjustment (positive or negative) with an audit note
 */
router.post('/:id/credits', csrfProtection, async (req, res) => {
  try {
    const { amount, notes, requestId } = req.body || {};
    const result = await runAdminCreditAdjustment({
      db: dbUnified,
      partnerId: req.params.id,
      actorId: req.user.id,
      actorEmail: req.user.email,
      amount,
      notes,
      requestId,
    });
    return res.json(result);
  } catch (error) {
    // Never report a successful adjustment after an uncertain ledger/audit write.
    const known = error.safeAdjustmentError === true && [400, 404, 409, 503].includes(error.status);
    const status = known ? error.status : 503;
    logger.error('Admin partner adjustment not confirmed', { partnerId: req.params.id, status });
    return res.status(status).json({
      error: known ? error.message : 'Adjustment outcome is unconfirmed. Retry the same request.',
      notApplied: error.notApplied === true,
    });
  }
});

module.exports = router;

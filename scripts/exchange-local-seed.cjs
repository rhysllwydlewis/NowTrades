'use strict';

// Operator-only fixture provisioning for a disposable loopback database. This
// module is not mounted on HTTP and does not simulate provider/registry events.
const { randomBytes, randomUUID } = require('node:crypto');
const DB_NAME = 'nowtrades_exchange_local';
const SCOPES = Object.freeze([
  'verify',
  'match',
  'review',
  'escrow',
  'support',
  'audit',
  'rules',
  'access',
  'finance',
]);
const ROLES = Object.freeze([
  ['buyer', 'Buyer organisation owner', 'customer'],
  ['seller', 'Seller organisation owner', 'customer'],
  ['buyer-signer', 'Buyer authorised signatory', 'customer'],
  ['seller-signer', 'Seller authorised signatory', 'customer'],
  ['reviewer-one', 'Independent review officer 1', 'admin'],
  ['reviewer-two', 'Independent review officer 2', 'admin'],
  ['applicant', 'New organisation applicant', 'customer'],
  ['outsider', 'Ordinary account without Exchange access', 'customer'],
]);

function isolatedSeedTarget(url) {
  return (
    ['postgresql:', 'postgres:'].includes(url.protocol) &&
    url.hostname === '127.0.0.1' &&
    Boolean(url.port) &&
    Number(url.port) !== 5432 &&
    url.pathname === `/${DB_NAME}` &&
    !url.search &&
    !url.hash &&
    url.username === 'nt_exchange_local' &&
    decodeURIComponent(url.password).length >= 24
  );
}

function validateLocalSeedEnvironment(env = process.env) {
  let url;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw Error('A dedicated loopback PostgreSQL connection is required for local Exchange.');
  }
  if (
    env.EXCHANGE_LOCAL_PREVIEW !== 'true' ||
    env.NODE_ENV !== 'development' ||
    env.EXCHANGE_MODE !== 'sandbox' ||
    env.MONGODB_URI ||
    env.MONGODB_LOCAL_URI ||
    env.NOWTRADES_LOCAL_ACCEPTANCE === 'true' ||
    Object.entries(env).some(([key, value]) => /^PG[A-Z_]+$/u.test(key) && Boolean(value)) ||
    !isolatedSeedTarget(url) ||
    (env.JWT_SECRET || '').length < 32 ||
    (env.ENCRYPTION_KEY !== undefined && env.ENCRYPTION_KEY.length < 32)
  ) {
    throw Error(
      'Local Exchange seeding requires explicit development mode, independent credentials and the dedicated loopback database.'
    );
  }
  return true;
}

function makeAccounts() {
  const speakeasy = require('speakeasy');
  return ROLES.map(([key, label, role]) => ({
    id: `exchange-local-${key}-${randomUUID()}`,
    key,
    label,
    role,
    email: `${key}@exchange-preview.example.invalid`,
    password: `${randomBytes(24).toString('base64url')}!Q7`,
    totpSecret: speakeasy.generateSecret({ length: 20 }).base32,
  }));
}

async function seedDomain(store, accounts, now) {
  const { parseCommand, execute } = require('../services/exchange/service');
  const { SCHEME_RULE } = require('../lib/exchange-domain');
  const byKey = Object.fromEntries(accounts.map(account => [account.key, account]));
  const identity = account => ({
    id: account.id,
    email: account.email,
    isStaff: account.role === 'admin',
    scopes: account.role === 'admin' ? [...SCOPES] : [],
    mfa: true,
  });
  const command = async (key, type, payload, additionalIdentity = {}) => {
    const parsed = parseCommand({ type, payload, requestId: randomUUID() });
    const result = await store.change(data =>
      execute(data, { ...identity(byKey[key]), ...additionalIdentity }, parsed, now)
    );
    return result.result;
  };
  const organisations = {};
  for (const side of ['buyer', 'seller']) {
    const owner = byKey[side];
    const name =
      side === 'buyer' ? 'Synthetic Northfield Heat Systems' : 'Synthetic Westbridge Renewables';
    const { id: orgId } = await command(side, 'APPLY_ORG', {
      legalName: name,
      registryId: `SIM-LOCAL-${side.toUpperCase()}`,
      eligibility: side === 'buyer' ? 'participant' : 'certificateHolder',
      companyNumber: `SIM-LOCAL-${side.toUpperCase()}`,
      country: 'United Kingdom',
      representative: owner.label,
      jobTitle: 'Synthetic compliance officer',
      contactEmail: owner.email,
      evidenceRef: `SIM-LOCAL-${side.toUpperCase()}-EVIDENCE`,
      privacyConsent: true,
    });
    organisations[side] = orgId;
    await command('reviewer-one', 'SUBMIT_ORG_REVIEW', {
      orgId,
      reference: `SIM-LOCAL-${side.toUpperCase()}-REVIEW`,
      notes: 'Synthetic local fixture only; no external records were consulted.',
      legalChecked: true,
      eligibilityChecked: true,
      authorityChecked: true,
    });
    await command('reviewer-two', 'VERIFY_ORG', {
      orgId,
      approved: true,
      reference: `SIM-LOCAL-${side.toUpperCase()}-DECISION`,
    });
    const signerKey = `${side}-signer`,
      signer = byKey[signerKey];
    const { id: inviteId } = await command(side, 'INVITE_MEMBER', {
      email: signer.email,
      role: 'signatory',
    });
    await command(signerKey, 'ACCEPT_INVITE', { inviteId });
    // These accounts have just been made by the trusted operator, and are
    // verified with a real stored OTP secret. The HTTP router independently
    // performs its fresh account eligibility lookup for subsequent invitations.
    await command(
      'reviewer-two',
      'APPROVE_MEMBER',
      {
        inviteId,
        reference: `SIM-LOCAL-${side.toUpperCase()}-SIGNATORY`,
      },
      { invitee: { id: signer.id, email: signer.email, eligible: true } }
    );
  }
  const schemeYear = SCHEME_RULE.schemeYear;
  await command('reviewer-one', 'VERIFY_HOLDING', {
    orgId: organisations.seller,
    schemeYear,
    quantityHalfUnits: 4000,
    reference: 'SIM-LOCAL-HOLDING',
  });
  const dealIds = [];
  for (const fixture of [
    { quantityHalfUnits: 2000, minLotHalfUnits: 100, unitPricePence: 30000, escrowFeePence: 59232 },
    { quantityHalfUnits: 400, minLotHalfUnits: 50, unitPricePence: 31500, escrowFeePence: 11846 },
  ]) {
    const { escrowFeePence, ...fields } = fixture;
    const { id: buyOrderId } = await command('buyer', 'CREATE_ORDER', {
      ...fields,
      schemeYear,
      side: 'buy',
    });
    const { id: sellOrderId } = await command('seller', 'CREATE_ORDER', {
      ...fields,
      schemeYear,
      side: 'sell',
    });
    const { id: dealId } = await command('reviewer-one', 'MATCH', {
      buyOrderId,
      sellOrderId,
      quantityHalfUnits: fields.quantityHalfUnits,
      unitPricePence: fields.unitPricePence,
      escrowFeePence,
    });
    dealIds.push(dealId);
  }
  await command('buyer', 'SAVE_OFFER', { dealId: dealIds[0], saved: true });
  await command('buyer', 'OPEN_CASE', {
    dealId: dealIds[0],
    subject: 'Synthetic offer question',
    message: 'Preview only: please explain the next independent review step.',
  });
  return { initialDealId: dealIds[0], dealIds };
}

async function seedExchangeLocal({ now = new Date().toISOString() } = {}) {
  validateLocalSeedEnvironment();
  // Do not import or connect any application database until the environment gate
  // above has passed. An existing process may already have a cached connection.
  const db = require('../db'),
    unified = require('../db-unified');
  const { SCHEME_RULE } = require('../lib/exchange-domain');
  const timestamp = Date.parse(now);
  if (
    !Number.isFinite(timestamp) ||
    timestamp < Date.parse(SCHEME_RULE.opensAt) ||
    timestamp >= Date.parse(SCHEME_RULE.stopNewAt)
  ) {
    throw Error('The sandbox seed requires a currently open supported scheme year.');
  }
  await unified.initializeDatabase();
  if (
    (await unified.getStatus()).engine !== 'postgresql' ||
    (await db.getDb()).databaseName !== DB_NAME
  ) {
    throw Error('Refusing to seed anything except the dedicated local PostgreSQL database.');
  }
  const accounts = makeAccounts();
  const bcrypt = require('bcryptjs');
  const { encrypt } = require('../utils/encryption');
  const { createStore } = require('../services/exchange/store');
  const rows = await Promise.all(
    accounts.map(async account => ({
      id: account.id,
      name: account.label,
      email: account.email,
      role: account.role,
      verified: true,
      passwordHash: await bcrypt.hash(account.password, 10),
      twoFactorEnabled: true,
      twoFactorSecret: encrypt(account.totpSecret),
      createdAt: new Date(timestamp).toISOString(),
    }))
  );
  const fixture = await unified.withTransaction(async () => {
    // The one-time marker serialises concurrent provisioning attempts; failed
    // fixture transactions roll back the marker and the account/domain records.
    const marker = await unified.insertIfAbsent(
      'exchange_local_preview_seed',
      { _id: 'once' },
      {
        _id: 'once',
        mode: 'sandbox',
        createdAt: new Date(timestamp).toISOString(),
      }
    );
    if (
      !marker.inserted ||
      (await unified.count('users', {}, { throwOnError: true })) ||
      (await unified.count('exchange_sandbox_v1', {}, { throwOnError: true }))
    ) {
      throw Error(
        'Refusing to seed an existing preview database; start a fresh disposable instance.'
      );
    }
    for (const row of rows) {
      const result = await unified.insertOne('users', row, { throwOnError: true });
      if (!result) {
        throw Error('Could not provision a synthetic preview account.');
      }
    }
    return seedDomain(createStore(), accounts, new Date(timestamp).toISOString());
  });
  const memberUserIds = accounts
    .filter(account => account.role !== 'admin' && account.key !== 'outsider')
    .map(account => account.id);
  const adminUserIds = accounts
    .filter(account => account.role === 'admin')
    .map(account => account.id);
  const adminScopes = Object.fromEntries(adminUserIds.map(id => [id, [...SCOPES]]));
  process.env.EXCHANGE_SANDBOX_USER_IDS = memberUserIds.join(',');
  process.env.EXCHANGE_ADMIN_USER_IDS = adminUserIds.join(',');
  process.env.EXCHANGE_ADMIN_SCOPES = JSON.stringify(adminScopes);
  // Only the caller receives the credentials. Neither domain records nor logs,
  // HTTP resources, source files or persisted seed markers contain plaintext.
  return { accounts, memberUserIds, adminUserIds, adminScopes, ...fixture };
}

module.exports = { seedExchangeLocal, validateLocalSeedEnvironment };

'use strict';

// Only the existing isolated website demo launcher invokes this provisioning.
// An operator-provided secret is required. It is never sent in HTTP, logged,
// committed or persisted as plaintext. All identities are reserved test users.
const { createHmac } = require('node:crypto');
const { ROLES, SCOPES, seedDomain } = require('./exchange-local-seed.cjs');
const { empty } = require('../services/exchange/store');
const {
  DB_NAME,
  initializeHostedStore,
  closeHostedStore,
} = require('../services/exchange/hosted-store');
function derive(key, purpose) {
  return createHmac('sha256', key).update(`nowtrades-hosted-exchange/v1/${purpose}`).digest();
}
function base32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0,
    acc = 0,
    output = '';
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += alphabet[(acc >>> bits) & 31];
    }
  }
  return output;
}
function fixtureAccounts(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/u.test(key)) {
    throw Error('Hosted preview secret must be 32 random bytes in hex');
  }
  return ROLES.map(([name, label, role]) => ({
    id: `exchange-hosted-${name}-v1`,
    key: name,
    label,
    role,
    email: `${name}@exchange-hosted.example.invalid`,
    password: `${derive(key, `${name}/password`).toString('base64url')}!Q7`,
    totpSecret: base32(derive(key, `${name}/otp`).subarray(0, 20)),
  }));
}
function configureHostedPreview(env = process.env) {
  if (env.EXCHANGE_HOSTED_PREVIEW !== 'true') {
    return null;
  }
  if (
    env.NOWTRADES_PRIVATE_DEMO !== 'true' ||
    env.NODE_ENV !== 'development' ||
    env.EXCHANGE_LOCAL_PREVIEW === 'true' ||
    env.DEMO_JWT_SECRET?.length < 32 ||
    !env.DEMO_JWT_SECRET ||
    env.JWT_SECRET !== env.DEMO_JWT_SECRET ||
    env.TRUST_PROXY !== 'true'
  ) {
    throw Error(
      'Hosted Exchange requires the isolated HTTPS demo launcher and persistent session key'
    );
  }
  const origin = new URL(env.BASE_URL);
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== env.BASE_URL ||
    origin.username ||
    origin.password
  ) {
    throw Error('Hosted Exchange requires canonical HTTPS');
  }
  const accounts = fixtureAccounts(env.EXCHANGE_HOSTED_SEED_KEY);
  const primary = new URL(env.DATABASE_URL);
  if (!env.EXCHANGE_HOSTED_DATABASE_URL) {
    if (primary.pathname !== '/nowtrades') {
      throw Error('Refusing to derive an Exchange database from an unknown staging database');
    }
    primary.pathname = `/${DB_NAME}`;
    env.EXCHANGE_HOSTED_DATABASE_URL = primary.toString();
  }
  env.EXCHANGE_HOSTED_ORIGIN = origin.origin;
  env.EXCHANGE_MODE = 'sandbox';
  env.EXCHANGE_SIMULATOR = 'disabled';
  env.EXCHANGE_SANDBOX_USER_IDS = accounts
    .filter(a => a.role !== 'admin' && a.key !== 'outsider')
    .map(a => a.id)
    .join(',');
  env.EXCHANGE_ADMIN_USER_IDS = accounts
    .filter(a => a.role === 'admin')
    .map(a => a.id)
    .join(',');
  env.EXCHANGE_ADMIN_SCOPES = JSON.stringify(
    Object.fromEntries(accounts.filter(a => a.role === 'admin').map(a => [a.id, [...SCOPES]]))
  );
  return accounts;
}
function gatewayInternalCheck(req, originValue, port) {
  const headers = req.headers || {};
  // Only the existing launcher-side loopback readiness client; proxy traffic
  // carries forwarded metadata and must use the public canonical host.
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) &&
    headers.host === `127.0.0.1:${port}` &&
    (headers.origin === undefined || headers.origin === originValue) &&
    headers['sec-fetch-site'] === undefined &&
    !Object.keys(headers).some(name => /^(?:forwarded|x-forwarded-.+|x-real-ip)$/u.test(name))
  );
}
function gatewayRequestAllowed(req, originValue, port) {
  const origin = new URL(originValue);
  const headers = req.headers || {};
  if (gatewayInternalCheck(req, originValue, port)) {
    return true;
  }
  if (
    headers.host !== origin.host ||
    (headers.origin !== undefined && headers.origin !== origin.origin)
  ) {
    return false;
  }
  if (
    headers['sec-fetch-site'] === undefined ||
    ['same-origin', 'none'].includes(headers['sec-fetch-site'])
  ) {
    return true;
  }
  let path = '';
  try {
    path = decodeURIComponent(String(req.url || '/').split('?', 1)[0]);
  } catch {
    return false;
  }
  return (
    /^\/[a-z0-9/_.-]*$/iu.test(path) &&
    !path.includes('//') &&
    !path.split('/').some(part => /^\.{1,2}$/u.test(part)) &&
    !/^\/(?:api|internal)(?:\/|$)/iu.test(path) &&
    ['same-site', 'cross-site'].includes(headers['sec-fetch-site']) &&
    headers.origin === undefined &&
    ['GET', 'HEAD'].includes(req.method) &&
    headers['sec-fetch-mode'] === 'navigate' &&
    headers['sec-fetch-dest'] === 'document'
  );
}
async function initialData(accounts, now) {
  let state = empty();
  // Build one private aggregate before the single atomic persistent insert.
  // This temporary builder is not an HTTP store or fallback.
  await seedDomain(
    {
      change: transform => {
        const { data, result, unchanged } = transform(structuredClone(state));
        if (!unchanged) {
          state = data;
        }
        return Promise.resolve({ data: state, result });
      },
    },
    accounts,
    now,
    'HOSTED'
  );
  return state;
}
async function provisionHostedAccounts(db, accounts, now) {
  const bcrypt = require('bcryptjs');
  const encryption = require('../utils/encryption');
  await db.withTransaction(async () => {
    for (const account of accounts) {
      const prior = await db.findOne('users', { id: account.id }, { throwOnError: true });
      const emailOwner = await db.findOne(
        'users',
        { email: account.email },
        { throwOnError: true }
      );
      if (
        (prior &&
          (prior.exchangeHostedPreviewOnly !== true ||
            prior.email !== account.email ||
            prior.role !== account.role)) ||
        (emailOwner && emailOwner.id !== account.id)
      ) {
        throw Error('Reserved hosted test identity collision');
      }
      if (
        prior &&
        (prior.verified !== true ||
          prior.twoFactorEnabled !== true ||
          require('../utils/accountRestriction').getAccountRestriction(prior))
      ) {
        throw Error('Hosted test identity is restricted; operator review required');
      }
      if (
        prior &&
        (await bcrypt.compare(account.password, prior.passwordHash || '')) &&
        encryption.decrypt(prior.twoFactorSecret) === account.totpSecret
      ) {
        continue;
      }
      const fields = {
        id: account.id,
        name: account.label,
        email: account.email,
        role: account.role,
        exchangeHostedPreviewOnly: true,
        verified: true,
        twoFactorEnabled: true,
        passwordChangedAt: now,
        twoFactorChangedAt: now,
        passwordHash: await bcrypt.hash(account.password, 12),
        twoFactorSecret: encryption.encrypt(account.totpSecret),
      };
      if (prior) {
        const changed = await db.updateOne(
          'users',
          {
            id: account.id,
            email: account.email,
            role: account.role,
            exchangeHostedPreviewOnly: true,
          },
          { $set: fields, $unset: { twoFactorBackupCodes: '', twoFactorSetupSessionId: '' } },
          { throwOnError: true }
        );
        if (!changed) {
          throw Error('Hosted test identity update failed');
        }
      } else {
        const inserted = await db.insertOne(
          'users',
          { ...fields, createdAt: now },
          { throwOnError: true }
        );
        if (!inserted) {
          throw Error('Hosted test identity insert failed');
        }
      }
    }
  });
}
async function prepareHostedPreview(db) {
  const accounts = configureHostedPreview();
  if (!accounts) {
    return false;
  }
  try {
    if (!require('../middleware/exchangeHostedPreview').hostedPreviewConfigured()) {
      throw Error('Hosted preview boundary configuration failed');
    }
    if ((await db.getStatus()).engine !== 'postgresql') {
      throw Error('Dedicated host preview requires PostgreSQL');
    }
    await initializeHostedStore(() => initialData(accounts, new Date().toISOString()));
    await provisionHostedAccounts(db, accounts, new Date().toISOString());
    return true;
  } catch (error) {
    await closeHostedStore().catch(() =>
      console.warn('Hosted Exchange preview store cleanup failed')
    );
    throw error;
  }
}
module.exports = {
  fixtureAccounts,
  configureHostedPreview,
  gatewayRequestAllowed,
  gatewayInternalCheck,
  initialData,
  provisionHostedAccounts,
  prepareHostedPreview,
};

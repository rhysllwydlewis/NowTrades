'use strict';

const { isOwnerEmail } = require('../middleware/domain-admin');

function accountId(user) {
  return user?.id || (user?._id ? String(user._id) : null);
}

/** Destructive and credential-changing actions must not be available against
 * the owner, the caller or another administrator. Administrative role changes
 * are a separate workflow; they must not be achieved through account recovery. */
function protectedAccountReason(user, actor) {
  if (!user) {
    return null;
  }
  if (user.isOwner === true || user.role === 'owner' || isOwnerEmail(user.email || '')) {
    return 'owner';
  }
  if (user.role === 'admin') {
    return accountId(user) === accountId(actor) ? 'self' : 'admin';
  }
  if (accountId(user) && accountId(user) === accountId(actor)) {
    return 'self';
  }
  if (['moderator', 'support'].includes(user.role)) {
    return 'staff';
  }
  return null;
}

/** Compare with the exact account role, address and owner flag that were
 * inspected before the operation. Mutation after role promotion or account
 * replacement must fail, not act on newly protected credentials. */
function accountWriteProof(user, extraFields = []) {
  const filter = user.id ? { id: user.id } : { _id: user._id };
  for (const field of ['role', 'email', 'isOwner', ...extraFields]) {
    const value = field.split('.').reduce((record, key) => record?.[key], user);
    filter[field] = value === undefined ? { $exists: false } : value;
  }
  return filter;
}

// Both legacy and v2 account editors must fence a provider link that happens
// after they inspect the current address and before their write.
const identityProofFields = [
  'signupMethod',
  'authProvider',
  'authProviderIds.google',
  'authProviderIds.apple',
  'authProviderIds.facebook',
  'googleSub',
  'appleSub',
  'facebookSub',
  'passwordHash',
];

function restrictionDto(user, changes) {
  const merged = { ...user, ...changes };
  return {
    id: accountId(merged),
    email: merged.email,
    role: merged.role,
    suspended: Boolean(merged.suspended),
    suspendedAt: merged.suspendedAt || null,
    suspensionReason: merged.suspensionReason || null,
    suspensionDuration: merged.suspensionDuration || null,
    suspensionExpiresAt: merged.suspensionExpiresAt || null,
    banned: Boolean(merged.banned),
    bannedAt: merged.bannedAt || null,
    banReason: merged.banReason || null,
  };
}

module.exports = { protectedAccountReason, accountWriteProof, identityProofFields, restrictionDto };

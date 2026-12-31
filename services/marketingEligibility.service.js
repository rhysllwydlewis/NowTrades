'use strict';

const db = require('../db-unified');
const validator = require('validator');
const { getAccountRestriction } = require('../utils/accountRestriction');

function normalizedEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// Both account consent aliases are written together by the preference endpoint.
// An explicit false takes precedence over a stale true; an absent legacy alias
// does not invalidate an otherwise explicit opt-in.
function hasAccountConsent(user) {
  return (
    user.notify_marketing !== false &&
    user.marketingOptIn !== false &&
    (user.notify_marketing === true || user.marketingOptIn === true)
  );
}

// All campaign modes and the user-marketing export use the same local policy.
// Newsletter consent is distinct from account marketing consent; global opt-out,
// delivery suppression, and account suspension apply across both sources.
async function marketingAudience(audience) {
  const [users, subscribers] = await Promise.all([
    db.read('users', { throwOnError: true, requireCurrent: true }),
    db.read('newsletterSubscribers', { throwOnError: true, requireCurrent: true }),
  ]);
  if (!Array.isArray(users) || !Array.isArray(subscribers)) {
    throw new Error('Marketing consent data is unavailable.');
  }

  const blocked = new Set();
  const accountOptOut = new Set();
  for (const user of users) {
    const email = normalizedEmail(user.email);
    if (getAccountRestriction(user) || user.emailUnsubscribed || user.emailBounced) {
      blocked.add(email);
    }
    if (user.notify_marketing === false || user.marketingOptIn === false) {
      accountOptOut.add(email);
    }
  }
  for (const subscriber of subscribers) {
    if (subscriber.status === 'unsubscribed') {
      blocked.add(normalizedEmail(subscriber.email));
    }
  }

  const recipients = new Map();
  function add(email, name, role) {
    const key = normalizedEmail(email);
    if (!validator.isEmail(key) || blocked.has(key) || recipients.has(key)) {
      return;
    }
    recipients.set(key, { email: key, name: name || 'Subscriber', role: role || '' });
  }
  if (audience === 'marketing' || audience === 'both') {
    for (const user of users) {
      if (hasAccountConsent(user) && !accountOptOut.has(normalizedEmail(user.email))) {
        add(user.email, user.name || user.username, user.role);
      }
    }
  }
  if (audience === 'newsletter' || audience === 'both') {
    for (const subscriber of subscribers) {
      if (subscriber.status === 'active') {
        add(subscriber.email, subscriber.name);
      }
    }
  }
  return Array.from(recipients.values());
}

module.exports = { marketingAudience, hasAccountConsent };

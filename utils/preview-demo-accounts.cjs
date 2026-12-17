'use strict';

function demoAccountEmails(role) {
  return [`${role}@nowtrades.local`, `${role}@eventflow.local`];
}

async function findDemoAccount(db, role) {
  const [current, legacy] = demoAccountEmails(role);
  const currentUser = await db.findOne('users', { email: current });
  return currentUser || db.findOne('users', { email: legacy });
}

module.exports = { demoAccountEmails, findDemoAccount };

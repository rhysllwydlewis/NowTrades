'use strict';

const { isDeepStrictEqual } = require('util');
const db = require('../db-unified');

const strict = { throwOnError: true, requireCurrent: true };

function validateAutomation(automation) {
  if (
    !automation ||
    typeof automation !== 'object' ||
    Array.isArray(automation) ||
    !Object.hasOwn(automation, 'enabled') ||
    typeof automation.enabled !== 'boolean'
  ) {
    throw new Error('Automation settings are malformed.');
  }
  return automation;
}

function configuredAutomation(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Settings document is malformed.');
  }
  if (!Object.hasOwn(settings, 'newsletterAutomation') || settings.newsletterAutomation === null) {
    return null;
  }
  return validateAutomation(settings.newsletterAutomation);
}

async function readAutomation() {
  return configuredAutomation(await db.read('settings', strict));
}

// The scheduler and admin editor must merge only their own fields onto the
// latest configuration. Never restore an older enabled value after a run.
async function mutateAutomation(change) {
  return db.withTransaction(
    async () => {
      const settings = await db.read('settings', strict);
      const previous = configuredAutomation(settings) ?? {};
      const automation = validateAutomation(JSON.parse(JSON.stringify(change(previous))));
      const result = await db.writeAndVerify('settings', {
        ...settings,
        newsletterAutomation: automation,
      });
      if (result?.success !== true || result?.verified !== true) {
        throw new Error('Automation settings write was not confirmed.');
      }
      const current = await readAutomation();
      if (!isDeepStrictEqual(JSON.parse(JSON.stringify(current)), automation)) {
        throw new Error('Automation settings readback did not match.');
      }
      return current;
    },
    { requireRollback: true, lockCollections: ['settings'] }
  );
}

module.exports = { readAutomation, mutateAutomation };

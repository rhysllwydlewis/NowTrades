'use strict';

const { isDeepStrictEqual: equal } = require('node:util');
const db = require('../db-unified');
const { referenceIndex } = require('./homepageCollageReferences');
const { verifyNewAssignments, configuredOrigin } = require('./homepageMediaIntegrity.service');

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const problem = (status, message) => Object.assign(new Error(message), { status });

// A changed array is one ordered value. Merging concurrent reorders by index can
// pair the wrong filenames and credits, so ask the editor to review instead.
function mergeDraft(base, draft, current) {
  if (equal(draft, base) || equal(draft, current)) {
    return current;
  }
  if (record(draft) && record(base) && record(current)) {
    const merged = { ...current };
    for (const [key, value] of Object.entries(draft)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) {
        throw problem(400, 'Invalid homepage setting.');
      }
      merged[key] = mergeDraft(base[key], value, current[key]);
    }
    return merged;
  }
  if (equal(current, base)) {
    return draft;
  }
  throw problem(
    409,
    'Another editor changed this setting. Your draft has been kept. Copy your changes before refreshing and reviewing the latest version.'
  );
}

function mergeReviewedSettings(payload, current) {
  const { reviewedSettings, ...edit } = payload;
  if (edit.settings !== undefined) {
    if (!record(reviewedSettings)) {
      throw problem(
        428,
        'Refresh this editor before saving homepage settings. Copy any unsaved changes first.'
      );
    }
    edit.settings = mergeDraft(reviewedSettings, edit.settings, current);
  }
  return edit;
}

let localQueue = Promise.resolve();
function changeHomepageSettings(update) {
  const work = async () => {
    const current = await db.read('settings', { requireCurrent: true, throwOnError: true });
    if (!record(current)) {
      throw problem(503, 'Current homepage settings are unavailable.');
    }
    const previous = referenceIndex(current, configuredOrigin()).refs;
    const next = update(current);
    await verifyNewAssignments(previous, next);
    const result = await db.writeAndVerify('settings', next);
    if (
      result?.success !== true ||
      result?.verified !== true ||
      !equal(result.data, JSON.parse(JSON.stringify(next)))
    ) {
      throw problem(503, 'The homepage change could not be confirmed.');
    }
    return result.data;
  };
  // Keep the single-process queue and the shared database transaction lock.
  const next = localQueue.then(() =>
    db.withTransaction(work, { requireRollback: true, lockCollections: ['settings'] })
  );
  localQueue = next.catch(() => undefined);
  return next;
}

module.exports = { changeHomepageSettings, mergeReviewedSettings };

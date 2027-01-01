'use strict';

const db = require('../db-unified');
const { listCollageMedia, mimeFor } = require('./homepageCollageCatalog');
const { referenceIndex, collectPaths, localFile } = require('./homepageCollageReferences');
const { uid } = require('../store');

const COLLECTION = 'homepage_media_retirements';
const strict = { requireCurrent: true, throwOnError: true };
const issue = (status, message) => Object.assign(new Error(message), { status });
function configuredOrigin() {
  try {
    return new URL(process.env.BASE_URL || process.env.APP_BASE_URL).origin;
  } catch {
    return undefined;
  }
}
async function retiredRows() {
  const rows = await db.read(COLLECTION, strict);
  if (!Array.isArray(rows)) {
    throw issue(503, 'The upload library could not be read.');
  }
  return rows;
}
async function listAvailableUploads() {
  const [rows, retired] = await Promise.all([listCollageMedia(), retiredRows()]);
  const hidden = new Set(retired.map(row => row.filename));
  return rows.filter(row => !hidden.has(row.filename));
}
async function verifyNewAssignments(previous, next) {
  const after = referenceIndex(next, configuredOrigin()).refs;
  const added = [...after.keys()].filter(file => !previous.has(file));
  if (!added.length) {
    return;
  }
  const available = new Set((await listAvailableUploads()).map(row => row.filename));
  if (added.some(file => !available.has(file))) {
    throw issue(
      409,
      'An upload in this change is no longer in the library. Review the selected media before saving.'
    );
  }
}
function referencesOutsideVersionSettings(value, filename) {
  let found = false;
  collectPaths(value, '', text => {
    const file = localFile(text, configuredOrigin());
    // An unverified absolute URL sharing our path is ambiguous: retain the asset.
    if (file?.filename === filename || file?.issue) {
      found = true;
    }
  });
  return found;
}
async function retireUpload(filename, actor) {
  if (!filename || filename.includes('..') || /[/\\]/.test(filename) || !mimeFor(filename)) {
    throw issue(400, 'Choose a valid upload.');
  }
  const receipt = await db.withTransaction(
    async () => {
      const [settings, content, categories] = await Promise.all([
        db.read('settings', strict),
        db.read('content', strict),
        db.read('categories', strict),
      ]);
      const singleton = s => s !== null && typeof s === 'object' && !Array.isArray(s);
      if (!singleton(settings) || !singleton(content) || !Array.isArray(categories)) {
        throw issue(503, 'Current media assignments could not be checked.');
      }
      const index = referenceIndex(settings, configuredOrigin());
      if (
        index.refs.has(filename) ||
        referencesOutsideVersionSettings(content.homepage, filename) ||
        categories.some(c => referencesOutsideVersionSettings(c.heroImage, filename))
      ) {
        throw issue(
          409,
          'This upload is in use. Remove its homepage or category assignments first.'
        );
      }
      if (index.issues.length) {
        throw issue(
          409,
          'Some saved homepage media references could not be verified. The upload was kept.'
        );
      }
      const existing = await db.findOne(COLLECTION, { id: filename }, strict);
      if (existing?.filename === filename) {
        return { filename, archived: true, alreadyArchived: true };
      }
      if (!(await listCollageMedia()).some(r => r.filename === filename)) {
        throw issue(404, 'Upload not found.');
      }
      const archive = {
        id: filename,
        filename,
        archivedAt: new Date().toISOString(),
        actorId: actor.id,
      };
      if (
        !(await db.insertOne(COLLECTION, archive, strict)) ||
        !(await db.findOne(COLLECTION, { id: filename, archivedAt: archive.archivedAt }, strict))
      ) {
        throw issue(503, 'The archive could not be confirmed.');
      }
      const audit = {
        id: uid('audit'),
        adminId: actor.id,
        action: 'COLLAGE_MEDIA_ARCHIVED',
        targetType: 'homepage-media',
        targetId: filename,
        timestamp: archive.archivedAt,
      };
      if (!(await db.insertOne('audit_logs', audit, strict))) {
        throw issue(503, 'The archive could not be recorded.');
      }
      return { filename, archived: true, alreadyArchived: false };
    },
    {
      requireRollback: true,
      lockCollections: ['settings', 'content', 'categories', COLLECTION, 'audit_logs'],
    }
  );
  return receipt;
}
module.exports = { listAvailableUploads, retireUpload, verifyNewAssignments, configuredOrigin };

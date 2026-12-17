'use strict';

// Expose only the immutable revision of the code running on the preview.
function previewReadiness(ready, revision) {
  return {
    status: ready ? 'ok' : 'initializing',
    mode: 'public-isolated-demo',
    database: 'postgresql',
    externalDatabase: true,
    ...(/^[a-f0-9]{40}$/.test(revision ?? '') ? { revision } : {}),
  };
}

// Keep both operation and fixture cleanup failures visible in startup evidence.
async function checkWithCleanup(check, cleanup) {
  const errors = [];
  try {
    await check();
  } catch (error) {
    errors.push(error);
  }
  try {
    await cleanup();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, errors.map(error => error.message).join('; cleanup: '));
  }
}

// Begin closing the listener before draining connections, so nothing new
// can join while the preview is failing startup.
function closeFailedPreview(gateway, closeDatabase) {
  return checkWithCleanup(
    () =>
      new Promise((resolve, reject) => {
        gateway.close(error => (error ? reject(error) : resolve()));
        gateway.closeAllConnections();
      }),
    closeDatabase
  );
}

// Run all fixture checks so one failure does not hide another, but do not
// advertise readiness if any required check failed (including nested checks).
async function runPreviewChecks(register, logger = console) {
  const errors = [];
  await register(async (label, check) => {
    try {
      await check();
      logger.log(`Extended check PASS: ${label}`);
    } catch (error) {
      errors.push(new Error(label, { cause: error }));
      logger.error(`Extended check FAIL: ${label} — ${error.message}`);
    }
  });
  if (errors.length > 0) throw new AggregateError(errors, 'Required preview checks failed');
}

module.exports = { previewReadiness, checkWithCleanup, closeFailedPreview, runPreviewChecks };

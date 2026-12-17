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
async function closeFailedPreview(gateway, closeDatabase) {
  return checkWithCleanup(
    () =>
      new Promise((resolve, reject) => {
        gateway.close(error => (error ? reject(error) : resolve()));
        gateway.closeAllConnections();
      }),
    closeDatabase
  );
}

module.exports = { previewReadiness, checkWithCleanup, closeFailedPreview };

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

module.exports = { previewReadiness };

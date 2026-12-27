'use strict';

function explicitLocalPreview(env) {
  const marker = env.EXCHANGE_LOCAL_PREVIEW;
  if (marker === 'true') {
    return true;
  }
  if (marker === undefined || marker === '' || marker === 'false') {
    return false;
  }
  throw Error('EXCHANGE_LOCAL_PREVIEW must be the exact value true, false, or unset');
}

/** Local mode is installed only by the dedicated launcher, never by a .env
 * file. Stage ordinary configuration first so a refused file cannot leave
 * preview mode or other configuration partially applied in the process. */
function loadExchangePreviewEnvironment(
  env = process.env,
  loadDotenv = options => require('dotenv').config(options)
) {
  if (explicitLocalPreview(env)) {
    return true;
  }
  const staged = { ...env };
  loadDotenv({ processEnv: staged });
  if (explicitLocalPreview(staged)) {
    throw Error('Local Exchange preview must be launched explicitly, not enabled by a .env file');
  }
  Object.assign(env, staged);
  return false;
}

module.exports = { loadExchangePreviewEnvironment };

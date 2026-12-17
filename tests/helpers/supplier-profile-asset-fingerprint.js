'use strict';

const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const publicFolder = resolve(__dirname, '../../public');

// This is the content-based cache key used by the supplier profile's entry and leaf assets.
function profileAssetVersion(asset) {
  return createHash('sha256')
    .update(readFileSync(resolve(publicFolder, asset)))
    .digest('hex')
    .slice(0, 12);
}

module.exports = { profileAssetVersion };

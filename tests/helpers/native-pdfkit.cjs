'use strict';

const { createRequire } = require('node:module');

// Node's native loader supports PDFKit's ESM dependency graph; Jest 29 does not.
// Explicit jest.mock('pdfkit') in isolated tests still overrides the mapping.
const nativeRequire = createRequire(__filename);
module.exports = nativeRequire('pdfkit');

'use strict';

// Bypass Jest's CommonJS resolver for PDFKit's native ESM dependency graph.
// Node 22 loads the real package without a mock or test-only PDF substitute.
const { createRequire } = process.getBuiltinModule('module');
const nativeRequire = createRequire(__filename);
const pdfkit = nativeRequire('pdfkit');
module.exports = typeof pdfkit === 'function' ? pdfkit : pdfkit.default;

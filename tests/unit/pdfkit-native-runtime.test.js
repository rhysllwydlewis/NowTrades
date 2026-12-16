'use strict';

// The legacy eslint resolver cannot resolve PDFKit's nested conditional exports.
// eslint-disable-next-line node/no-missing-require
const PDFDocument = require('pdfkit');

test('loads real PDFKit and emits a valid PDF through Node module interoperability', async () => {
  const doc = new PDFDocument();
  const chunks = [];
  const completed = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('end', resolve);
    doc.once('error', reject);
  });
  doc.text('NowTrades real PDF runtime');
  doc.end();
  await completed;
  const buffer = Buffer.concat(chunks);
  expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  expect(buffer.toString().trimEnd().endsWith('%%EOF')).toBe(true);
});

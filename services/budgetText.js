'use strict';

const { stripHtml } = require('../utils/helpers');

// A numeric comparison starts with a digit (optionally preceded by =, currency,
// sign and horizontal spacing), never with a tag name. Keep the entire string
// only when every angle bracket is demonstrably part of such a comparison.
// Ambiguous input and actual markup retain the previous strict sanitizer.
const NUMERIC_COMPARISON = /[<>]=?[ \t]*(?:[£$€][ \t]*)?[-+]?\d/gu;

function budgetText(value) {
  const text = String(value).trim();
  return /[<>]/u.test(text.replace(NUMERIC_COMPARISON, '')) ? stripHtml(text) : text;
}

module.exports = { budgetText };

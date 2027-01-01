'use strict';

const defaults = require('../config/public-faq-defaults.json');
const safeOrder = value =>
  Number.isSafeInteger(value) && value >= 0 && value <= 100000 ? value : 0;

function faqRows(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw Object.assign(new Error('FAQ content is unavailable.'), { status: 503 });
  }
  // The shipped questions are the initial, already-published CMS state. An
  // explicitly saved empty collection must never resurrect deleted questions.
  const rows = content.faqs === undefined ? defaults : content.faqs;
  if (
    !Array.isArray(rows) ||
    rows.some(
      row =>
        !row ||
        typeof row.id !== 'string' ||
        typeof row.question !== 'string' ||
        !row.question.trim() ||
        typeof row.answer !== 'string' ||
        !row.answer.trim()
    )
  ) {
    throw Object.assign(new Error('FAQ records are unavailable.'), { status: 503 });
  }
  return rows;
}

function faqDisplayFields(row) {
  return {
    order: safeOrder(row.order),
    category: typeof row.category === 'string' && row.category.trim() ? row.category : 'General',
  };
}

function orderedFaqRows(content) {
  return [...faqRows(content)].sort((a, b) => safeOrder(a.order) - safeOrder(b.order));
}

function publicFaqRows(content) {
  return orderedFaqRows(content).map(row => {
    // Links on the original shipped questions are retained only while that
    // approved question and answer are unchanged. Arbitrary CMS fields never
    // become public HTML/link destinations.
    const builtin = defaults.find(
      item => item.id === row.id && item.question === row.question && item.answer === row.answer
    );
    return {
      question: row.question,
      answer: row.answer,
      category: faqDisplayFields(row).category,
      ...(builtin ? { link: builtin.link } : {}),
    };
  });
}

async function readPublicFaqRows() {
  const database = require('../db-unified');
  return publicFaqRows(
    await database.read('content', { requireCurrent: true, throwOnError: true })
  );
}

module.exports = { faqRows, faqDisplayFields, orderedFaqRows, publicFaqRows, readPublicFaqRows };

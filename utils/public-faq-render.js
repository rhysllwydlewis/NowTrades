'use strict';

const escapeHtml = value =>
  value.replace(
    /[&<>"']/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
const categoryLabels = new Map([
  ['hiring', 'Finding and hiring trades'],
  ['account', 'Accounts and support'],
]);
const categoryLabel = name => categoryLabels.get(name) || name;

function renderFaqTopics(rows) {
  const topics = [...new Set(rows.map(row => row.category))];
  return `<option value="">All topics</option>${topics
    .map(name => `<option value="${escapeHtml(name)}">${escapeHtml(categoryLabel(name))}</option>`)
    .join('')}`;
}
function renderFaqItems(rows, unavailable) {
  if (!rows.length) {
    return unavailable
      ? '<p>FAQs are currently unavailable. <a href="/contact">Contact support</a>.</p>'
      : '<p>No FAQs have been published. <a href="/contact">Contact support</a>.</p>';
  }
  return rows
    .map(
      row =>
        `<details class="faq-item" data-category="${escapeHtml(row.category)}"><summary>${escapeHtml(row.question)}</summary><p>${escapeHtml(row.answer)}</p>${row.link ? `<a href="${escapeHtml(row.link.href)}">${escapeHtml(row.link.label)}</a>` : ''}</details>`
    )
    .join('');
}
function renderFaqSchema(rows) {
  if (!rows.length) {
    return '';
  }
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: rows.map(row => ({
      '@type': 'Question',
      name: row.question,
      acceptedAnswer: { '@type': 'Answer', text: row.answer },
    })),
  };
  const json = JSON.stringify(schema)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
  return `<script type="application/ld+json">${json}</script>`;
}
function replaceSection(html, name, value) {
  const pattern = new RegExp(`<!-- FAQ_${name}_START -->[\\s\\S]*?<!-- FAQ_${name}_END -->`);
  if (!pattern.test(html)) {
    throw new Error(`Missing FAQ template section: ${name}`);
  }
  return html.replace(pattern, () => value);
}
function renderFaqPage(html, rows, unavailable = false) {
  let result = replaceSection(html, 'SCHEMA', renderFaqSchema(rows));
  result = replaceSection(result, 'TOPICS', renderFaqTopics(rows));
  return replaceSection(result, 'ITEMS', renderFaqItems(rows, unavailable));
}
module.exports = { renderFaqPage };

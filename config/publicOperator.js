'use strict';

const isEmail = require('validator/lib/isEmail');

// Dedicated publication data only. Never infer the proprietor's identity or
// address from a login, profile, private mailbox, registered-office or billing record.
const MARKER = '<!-- nowtrades-public-operator -->';
const TYPE = 'PUBLIC_OPERATOR_TYPE';
const APPROVAL = 'PUBLIC_OPERATOR_DETAILS_APPROVED';
const NAME = 'PUBLIC_OPERATOR_LEGAL_NAME';
const STREET = 'PUBLIC_OPERATOR_BUSINESS_ADDRESS_LINE1';
const CITY = 'PUBLIC_OPERATOR_BUSINESS_CITY';
const POSTCODE = 'PUBLIC_OPERATOR_BUSINESS_POSTCODE';
const EMAIL = 'PUBLIC_OPERATOR_BUSINESS_EMAIL';
const FIELDS = [NAME, STREET, CITY, POSTCODE, EMAIL];

function isPublicProduction(env) {
  return (
    env.NODE_ENV === 'production' &&
    /^https:\/\/(?:www\.)?nowtrades\.com\/?$/.test(env.BASE_URL || '') &&
    env.NOWTRADES_PRIVATE_DEMO !== 'true' &&
    env.EXCHANGE_HOSTED_PREVIEW !== 'true' &&
    env.EXCHANGE_LOCAL_PREVIEW !== 'true'
  );
}

function validText(value) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 250 &&
    !/[\p{Cc}<>]/u.test(value) &&
    !/REPLACE_ME|placeholder|change[_ -]?me|\{\{/i.test(value)
  );
}

// Syntax only: the operator must independently confirm control and deliverability.
function validBusinessEmail(value) {
  if (!validText(value) || !isEmail(value, { allow_utf8_local_part: false })) {
    return false;
  }
  const domain = value.slice(value.lastIndexOf('@') + 1).toLowerCase();
  return !/(?:^|\.)(?:invalid|localhost|test|example|example\.(?:com|net|org))$/.test(domain);
}

function operatorProblems(env) {
  const problems = new Set();
  if (!isPublicProduction(env)) {
    problems.add('Public operator disclosure is production-only');
  }
  if (env[TYPE] !== 'sole-trader') {
    problems.add(TYPE);
  }
  if (env[APPROVAL] !== 'true') {
    problems.add(APPROVAL);
  }
  for (const field of FIELDS) {
    if (!validText(env[field])) {
      problems.add(field);
    }
  }
  if (/^\s*(?:p\.?\s*o\.?|post office)\s*box\b/i.test(env[STREET] || '')) {
    problems.add(STREET);
  }
  if (!validBusinessEmail(env[EMAIL])) {
    problems.add(EMAIL);
  }
  if (!/^(?:GIR\s?0AA|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})$/i.test((env[POSTCODE] || '').trim())) {
    problems.add(POSTCODE);
  }
  return [...problems];
}

function textForHtml(value) {
  return value.trim().replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function renderPublicOperator(html, env = process.env) {
  if (!html.includes(MARKER)) {
    return html;
  }
  // The preview and raw static file expose neither personal data nor empty rows.
  if (operatorProblems(env).length > 0) {
    return html.replace(MARKER, '');
  }
  const fields = FIELDS.map(key => textForHtml(env[key]));
  const [name, line1, city, postcode, email] = fields;
  const rows = [
    `<li><strong>Proprietor:</strong> ${name}, trading as VEXI</li>`,
    `<li><strong>Business address:</strong> ${line1}, ${city}, ${postcode}, United Kingdom</li>`,
    `<li><strong>Business email:</strong> ${email}</li>`,
  ].join('\n');
  return html.replace(MARKER, () => rows);
}

module.exports = { operatorProblems, renderPublicOperator };

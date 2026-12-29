'use strict';

const { validateIndexableHtml } = require('./seoAudit');

function productionTargets(
  canonical = 'https://nowtrades.com',
  alternate = 'https://www.nowtrades.com'
) {
  // This monitor runs on a schedule. It must never be redirected to a staging or unrelated host.
  if (
    !/^https:\/\/nowtrades\.com\/?$/.test(canonical) ||
    !/^https:\/\/www\.nowtrades\.com\/?$/.test(alternate)
  ) {
    throw Error(
      'Production synthetics require the first-party canonical and alternate HTTPS origins'
    );
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw Error('TLS verification must be enabled');
  }
  return {
    canonicalBaseUrl: 'https://nowtrades.com',
    alternateBaseUrl: 'https://www.nowtrades.com',
  };
}

function publicPageContract(html, expectedUrl, headers) {
  if (
    typeof html !== 'string' ||
    !/<html\b/i.test(html) ||
    /is parked free|render - application loading/i.test(html)
  ) {
    return false;
  }
  if (
    !String(headers?.get?.('content-type') || '')
      .toLowerCase()
      .includes('text/html')
  ) {
    return false;
  }
  if (!validateIndexableHtml({ html, expectedUrl, headers }).valid) {
    return false;
  }
  const pathname = new URL(expectedUrl).pathname;
  const pageMarkers = {
    '/': /<h1\b[^>]*>\s*Find Local Trades,/i,
    '/marketplace': /<h1\b[^>]*\bclass=["'][^"']*\bmkt-hero__title\b/i,
    '/pricing': /<h1\b[^>]*\bid=["']pricing-heading["']/i,
    '/suppliers': /<h1\b[^>]*>\s*Find a trade for your project/i,
  };
  return Boolean(pageMarkers[pathname]?.test(html) && /\bNowTrades\b/i.test(html));
}

module.exports = { productionTargets, publicPageContract };

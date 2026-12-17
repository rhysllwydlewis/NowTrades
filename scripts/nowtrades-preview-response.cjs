'use strict';

const NO_INDEX = 'noindex, nofollow, noarchive';
const NO_REFERRER = 'no-referrer';

// Node accepts writeHead headers as either an object or flat key/value pairs.
// Keep the pairs in order so unrelated repeated headers are not collapsed.
function headerPairs(headers) {
  if (Array.isArray(headers)) return headers;
  return Object.entries(headers || {}).flat();
}

function enforcePreviewResponse(response) {
  response.setHeader('X-Robots-Tag', NO_INDEX);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', NO_REFERRER);

  // Express removes the representation's content type when responding 304.
  // Keep it for the cache decision only; do not send it on the empty response.
  let removedContentType = '';
  const removeHeader = response.removeHeader.bind(response);
  response.removeHeader = function removePreviewHeader(name) {
    if (String(name).toLowerCase() === 'content-type') {
      removedContentType = response.getHeader(name) ?? removedContentType;
    }
    return removeHeader(name);
  };

  const sendHead = response.writeHead.bind(response);
  response.writeHead = function writePreviewHead(statusCode, reasonOrHeaders, explicitHeaders) {
    const hasReason = typeof reasonOrHeaders === 'string';
    const headers = headerPairs(hasReason ? explicitHeaders : reasonOrHeaders);
    let contentType =
      response.getHeader('Content-Type') ?? (statusCode === 304 ? removedContentType : '');
    for (let index = 0; index < headers.length; index += 2) {
      if (headers[index].toLowerCase() === 'content-type') {
        contentType = headers[index + 1];
      }
    }

    // Enforce at HTTP commit, after downstream handlers have applied their headers.
    // Fingerprinted non-HTML assets can retain the application's cache lifetime.
    const policy = new Map([
      ['x-robots-tag', NO_INDEX],
      ['referrer-policy', NO_REFERRER],
    ]);
    if (/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(String(contentType))) {
      policy.set('cache-control', 'no-store');
    }

    const safeHeaders = [];
    for (let index = 0; index < headers.length; index += 2) {
      const name = headers[index];
      if (!policy.has(name.toLowerCase())) {
        safeHeaders.push(name, headers[index + 1]);
      }
    }
    for (const [name, value] of policy) {
      response.setHeader(name, value);
    }
    return hasReason
      ? sendHead(statusCode, reasonOrHeaders, safeHeaders)
      : sendHead(statusCode, safeHeaders);
  };
}

module.exports = { enforcePreviewResponse };

'use strict';

/** Preserve the bookmark's filters and references, but the alias owns the tab. */
function canonicalAdminTabPath(requestUrl, destination, tab) {
  const queryStart = requestUrl.indexOf('?');
  const params = new URLSearchParams(queryStart === -1 ? '' : requestUrl.slice(queryStart + 1));
  params.delete('tab');
  params.append('tab', tab);
  return `${destination}?${params.toString()}`;
}

module.exports = { canonicalAdminTabPath };

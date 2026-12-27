'use strict';

// Used only inside the disposable preview process, before app modules load.
// Deny application-level HTTP/TCP egress instead of relying on absent API keys.
const net = require('node:net');
const path = require('node:path');

const HOST = '127.0.0.1';
const NOINDEX = 'noindex, nofollow, noarchive';
const LOCAL_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-src 'self'; object-src 'none'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'";

function networkError() {
  return Object.assign(new Error('External network is unavailable in this local preview.'), {
    code: 'LOCAL_PREVIEW_EGRESS_BLOCKED',
  });
}

function isAllowedSocket(args, allowedPorts) {
  // Node internal callers pass the result of net._normalizeArgs ([options, callback]).
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options =
    first && typeof first === 'object'
      ? first
      : { port: first, host: Array.isArray(args[0]) ? undefined : args[1] };
  return (
    !options.path &&
    !options.socket &&
    options.host === HOST &&
    /^(?:[1-9]\d*)$/.test(String(options.port)) &&
    allowedPorts.has(Number(options.port))
  );
}

function isAllowedFetch(input, webPort) {
  try {
    const target = new URL(input instanceof Request ? input.url : input);
    return (
      target.protocol === 'http:' &&
      target.hostname === HOST &&
      Number(target.port) === webPort &&
      !target.username &&
      !target.password
    );
  } catch {
    return false;
  }
}

function installLocalNetworkBoundary(pgPort, webPort) {
  if (
    !Number.isSafeInteger(pgPort) ||
    !Number.isSafeInteger(webPort) ||
    pgPort < 1024 ||
    webPort < 1024 ||
    pgPort > 65535 ||
    webPort > 65535 ||
    pgPort === webPort
  ) {
    throw new Error('Local network boundary requires two distinct high ports.');
  }
  const originalConnect = net.Socket.prototype.connect;
  const originalFetch = globalThis.fetch;
  const allowedPorts = new Set([pgPort, webPort]);
  net.Socket.prototype.connect = function localConnect(...args) {
    if (!isAllowedSocket(args, allowedPorts)) {
      throw networkError();
    }
    return originalConnect.apply(this, args);
  };
  globalThis.fetch = function localFetch(input, options) {
    if (!isAllowedFetch(input, webPort)) {
      return Promise.reject(networkError());
    }
    // Even same-origin redirects cannot be allowed to follow a remote location.
    return originalFetch(input, {
      ...options,
      redirect: options?.redirect === 'manual' ? 'manual' : 'error',
    });
  };
  return () => {
    globalThis.fetch = originalFetch;
    net.Socket.prototype.connect = originalConnect;
  };
}

function blocksIntegrationTarget(target) {
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//')) {
    return true;
  }
  try {
    const url = new URL(target, `http://${HOST}`);
    if (url.hostname !== HOST || url.protocol !== 'http:') {
      return true;
    }
    const canonical = path.posix
      .normalize(decodeURIComponent(url.pathname).replace(/\\/g, '/'))
      .toLowerCase();
    if (canonical === '/internal' || canonical.startsWith('/internal/')) {
      return true;
    }
    // Express mounts routes case-insensitively; compare the decoded, normalized
    // path, including versioned/nested API routes and trailing slash variants.
    return (
      /^\/api(?:\/|$)/.test(canonical) && /\/(?:webhooks?|integrations)(?:\/|$)/.test(canonical)
    );
  } catch {
    // An ambiguous request target should fail closed, not bypass the gateway.
    return true;
  }
}

function rawHeaderPairs(value) {
  if (Array.isArray(value)) {
    return value;
  }
  return Object.entries(value || {}).flat();
}

function policyName(name) {
  return ['cache-control', 'content-security-policy', 'x-robots-tag', 'referrer-policy'].includes(
    String(name).toLowerCase()
  );
}

function protectResponses(res) {
  const originalSet = res.setHeader.bind(res);
  const originalWrite = res.writeHead.bind(res);
  function reinforce(extraCsp = []) {
    const remembered = res.getHeader('Content-Security-Policy');
    const csp = [
      ...new Set([
        ...[remembered].flat().filter(Boolean),
        ...extraCsp.flat().filter(Boolean),
        LOCAL_CSP,
      ]),
    ];
    originalSet('X-Robots-Tag', NOINDEX);
    originalSet('Referrer-Policy', 'no-referrer');
    originalSet('Cache-Control', 'no-store');
    originalSet('Content-Security-Policy', csp);
  }
  reinforce();
  res.setHeader = (name, value) => {
    const lower = name.toLowerCase();
    if (lower === 'content-security-policy') {
      return originalSet(name, [...new Set([value].flat().concat(LOCAL_CSP))]);
    }
    if (lower === 'cache-control') {
      return originalSet(name, 'no-store');
    }
    if (lower === 'x-robots-tag') {
      return originalSet(name, NOINDEX);
    }
    if (lower === 'referrer-policy') {
      return originalSet(name, 'no-referrer');
    }
    return originalSet(name, value);
  };
  // Re-assert at commit: Node's writeHead headers and removeHeader otherwise
  // bypass a setHeader-only guard, including on direct stream/error routes.
  res.writeHead = function writePreviewHead(status, reasonOrHeaders, explicitHeaders) {
    const hasReason = typeof reasonOrHeaders === 'string';
    const pairs = rawHeaderPairs(hasReason ? explicitHeaders : reasonOrHeaders);
    const keep = [];
    const csp = [];
    for (let index = 0; index < pairs.length; index += 2) {
      if (String(pairs[index]).toLowerCase() === 'content-security-policy') {
        csp.push(pairs[index + 1]);
      }
      if (!policyName(pairs[index])) {
        keep.push(pairs[index], pairs[index + 1]);
      }
    }
    reinforce(csp);
    return hasReason ? originalWrite(status, reasonOrHeaders, keep) : originalWrite(status, keep);
  };
}

module.exports = {
  isAllowedSocket,
  isAllowedFetch,
  installLocalNetworkBoundary,
  blocksIntegrationTarget,
  protectResponses,
};

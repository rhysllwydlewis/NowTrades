'use strict';

const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const {
  isAllowedSocket,
  isAllowedFetch,
  installLocalNetworkBoundary,
  blocksIntegrationTarget,
  protectResponses,
} = require('../../scripts/exchange-local-network.cjs');

describe('disposable Exchange network boundary', () => {
  const ports = new Set([35781, 35782]);

  test('accepts only explicit loopback TCP endpoints, including normalized Node arguments', () => {
    expect(isAllowedSocket([35781, '127.0.0.1'], ports)).toBe(true);
    expect(isAllowedSocket([{ port: '35781', host: '127.0.0.1' }], ports)).toBe(true);
    expect(isAllowedSocket([[{ port: 35782, host: '127.0.0.1' }, undefined]], ports)).toBe(true);
    for (const args of [
      [35781],
      [35781, 'localhost'],
      [35781, '::1'],
      [35781, 'example.invalid'],
      [5432, '127.0.0.1'],
      [{ port: 35781, host: '127.0.0.1', path: '/tmp/socket' }],
      [{ port: 35781, host: '127.0.0.1', socket: {} }],
      [{ port: '35781x', host: '127.0.0.1' }],
      [{ fd: 5 }],
      ['/tmp/socket'],
    ]) {
      expect(isAllowedSocket(args, ports)).toBe(false);
    }
  });

  test('fetch permits only the local web origin and never credentials or sibling ports', () => {
    const base = 'http://127.0.0.1:35782';
    expect(isAllowedFetch(`${base}/exchange`, 35782)).toBe(true);
    expect(isAllowedFetch(new URL(base), 35782)).toBe(true);
    expect(isAllowedFetch(new Request(base), 35782)).toBe(true);
    for (const input of [
      'https://127.0.0.1:35782/',
      'http://127.0.0.1:35781/',
      'http://localhost:35782/',
      'http://user:pass@127.0.0.1:35782/',
      'https://example.invalid/',
      '/exchange',
      'not a URI',
    ]) {
      expect(isAllowedFetch(input, 35782)).toBe(false);
    }
  });

  test('rejects normalized integration variants without blocking genuine Exchange workspace paths', () => {
    for (const path of [
      '/internal',
      '/INTERNAL/secret',
      '/API/V1/WEBHOOKS/fake',
      '/api/v2/payments/webhook',
      '/api/v1/admin/webhooks/test',
      '/api/v1/%69ntegrations/status',
      '/api/v1/foo%2f..%2fwebhooks/',
      '/api/v1/a/../integrations',
      'http://127.0.0.1:35782/api/v1/exchange',
      '//example.invalid/exchange',
      '/api/v1/%',
    ]) {
      expect(blocksIntegrationTarget(path)).toBe(true);
    }
    for (const path of [
      '/',
      '/exchange',
      '/auth?redirect=/exchange',
      '/api/exchange/v1/session',
      '/api/exchange/v1/workspace',
      '/api/exchange/v1/documents/test',
      '/api/exchange/v1/commands',
      '/assets/js/pages/exchange.js',
      '/api/v1/example?destination=/internal',
    ]) {
      expect(blocksIntegrationTarget(path)).toBe(false);
    }
  });

  test('actual loopback HTTP works and direct writeHead cannot discard local security policy', async () => {
    const server = http.createServer((req, res) => {
      protectResponses(res);
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: 'https://example.invalid/' });
        res.end();
        return;
      }
      res.removeHeader('Content-Security-Policy');
      res.writeHead(200, {
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'public, max-age=9999',
        'Referrer-Policy': 'unsafe-url',
        'X-Robots-Tag': 'index',
        'Set-Cookie': ['a=1', 'b=2'],
        'Content-Type': 'text/plain',
      });
      res.end('ok');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const webPort = server.address().port;
    const pgPort = webPort === 35781 ? 35782 : 35781;
    const restore = installLocalNetworkBoundary(pgPort, webPort);
    const base = `http://127.0.0.1:${webPort}`;
    try {
      await expect(fetch('https://example.invalid/')).rejects.toMatchObject({
        code: 'LOCAL_PREVIEW_EGRESS_BLOCKED',
      });
      await expect(fetch(`http://127.0.0.1:${pgPort}`)).rejects.toMatchObject({
        code: 'LOCAL_PREVIEW_EGRESS_BLOCKED',
      });
      expect(() => net.connect({ host: 'example.invalid', port: 443 })).toThrow(
        'External network is unavailable'
      );
      // Follow neither a remote redirect nor a web request with embedded credentials.
      await expect(fetch(`${base}/redirect`)).rejects.toBeDefined();
      expect((await fetch(`${base}/redirect`, { redirect: 'manual' })).status).toBe(302);
      const response = await fetch(base);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('ok');
      expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(response.headers.get('content-security-policy')).toContain("connect-src 'self'");
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
      expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    } finally {
      restore();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
});

/**
 * Unit tests for verify-init.js
 *
 * Validates that the email verification page JS:
 *   - Calls the correct backend API endpoint (/api/v1/auth/verify)
 *   - Calls /api/v1/auth/me for user data post-verification
 *   - Calls /api/v1/auth/resend-verification for the resend form
 *   - Redirects to the correct dashboard URLs after verification
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const VERIFY_INIT = path.join(__dirname, '../../public/assets/js/pages/verify-init.js');

let content;

beforeAll(() => {
  content = fs.readFileSync(VERIFY_INIT, 'utf8');
});

describe('verify-init.js — API endpoints', () => {
  it('calls /api/v1/auth/verify for token verification', () => {
    expect(content).toContain('/api/v1/auth/verify');
  });

  it('calls /api/v1/auth/me to retrieve current user', () => {
    expect(content).toContain('/api/v1/auth/me');
  });

  it('calls /api/v1/auth/resend-verification for the resend form', () => {
    expect(content).toContain('/api/v1/auth/resend-verification');
  });

  it('does NOT call a /api/v2 verification endpoint', () => {
    expect(content).not.toMatch(/\/api\/v2\/auth\/verify/);
  });
});

describe('verify-init.js — redirect URLs after verification', () => {
  it('redirects admin users to /admin.html', () => {
    expect(content).toContain('/admin.html');
  });

  it('redirects supplier users to /dashboard/supplier', () => {
    expect(content).toContain('/dashboard/supplier');
  });

  it('redirects customer users to /dashboard/customer', () => {
    expect(content).toContain('/dashboard/customer');
  });

  it('does NOT redirect to /dashboard-supplier.html (use canonical clean route instead)', () => {
    expect(content).not.toContain("redirectUrl = '/dashboard-supplier.html'");
  });

  it('does NOT redirect to /dashboard-customer.html (use canonical clean route instead)', () => {
    expect(content).not.toContain("redirectUrl = '/dashboard-customer.html'");
  });

  it('does NOT redirect to /admin without .html extension (wrong path)', () => {
    expect(content).not.toContain("redirectUrl = '/admin'");
  });
});

describe('verify-init.js — verification does not establish a session', () => {
  const account = (id, role) => ({ id, role });
  test.each([
    ['signed out', null, { user: { id: 'customer-1' } }, '/auth'],
    [
      'matching customer',
      account('customer-1', 'customer'),
      { user: { id: 'customer-1' } },
      '/dashboard/customer',
    ],
    [
      'matching trade',
      account('trade-1', 'supplier'),
      { user: { id: 'trade-1' } },
      '/dashboard/supplier',
    ],
    ['matching admin', account('admin-1', 'admin'), { user: { id: 'admin-1' } }, '/admin.html'],
    ['different account', account('admin-1', 'admin'), { user: { id: 'customer-1' } }, '/auth'],
    [
      'already verified without an account ID',
      account('customer-1', 'customer'),
      { alreadyVerified: true },
      '/auth',
    ],
    [
      'session role takes precedence',
      account('customer-1', 'customer'),
      { user: { id: 'customer-1', role: 'admin' } },
      '/dashboard/customer',
    ],
  ])('%s offers and follows the safe route', async (_name, session, verification, destination) => {
    const location = { hostname: 'preview.example.invalid', search: '?token=fixture' };
    const elements = Object.fromEntries(
      ['actions', 'heading', 'status', 'icon'].map(id => [`verify-${id}`, { style: {} }])
    );
    const fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => verification })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ user: session }) });
    const setTimeout = jest.fn();
    const addEventListener = jest.fn();
    vm.runInNewContext(content, {
      URLSearchParams,
      console,
      fetch,
      setTimeout,
      window: { location },
      document: {
        readyState: 'loading',
        addEventListener,
        getElementById: id => elements[id] ?? null,
      },
    });
    expect(addEventListener).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
    await addEventListener.mock.calls[0][1]();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/auth/verify?token=fixture',
      '/api/v1/auth/me',
    ]);
    expect(elements['verify-actions'].innerHTML).toContain(`href="${destination}"`);
    expect(elements['verify-actions'].innerHTML).toContain(
      destination === '/auth' ? 'Go to Sign In' : 'Go to Dashboard'
    );
    const [redirect] = setTimeout.mock.calls.find(([, delay]) => delay === 3000);
    redirect();
    expect(location.href).toBe(destination);
  });
});

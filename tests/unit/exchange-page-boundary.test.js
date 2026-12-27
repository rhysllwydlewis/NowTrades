'use strict';
const {
  exchangePageBoundary,
  sandboxEnabled,
  canonicalPage,
  hasRecentOtp,
} = require('../../middleware/exchangePages');
const express = require('express');
const request = require('supertest');
function appFor(env) {
  const app = express();
  app.use(exchangePageBoundary(env));
  app.use((_req, res) => res.send('next handler'));
  return app;
}
describe('Exchange page boundary', () => {
  test.each([
    { NODE_ENV: 'production', EXCHANGE_MODE: 'sandbox' },
    { NODE_ENV: 'development' },
    { NODE_ENV: 'development', EXCHANGE_MODE: 'live' },
    { NODE_ENV: 'staging', EXCHANGE_MODE: 'sandbox' },
  ])('fails closed %j', async env => {
    for (const url of [
      '/exchange',
      '/exchange.html',
      '/Exchange.html',
      '/exchange-admin',
      '/exchange-admin.html',
      '/exchange/',
      '/%65xchange.html',
    ]) {
      await request(appFor(env))
        .get(url)
        .expect(404)
        .expect('Cache-Control', 'private, no-store')
        .expect('X-Robots-Tag', /noindex/);
    }
    await request(appFor(env)).get('/suppliers').expect(200, 'next handler');
  });
  test('rejects unauthenticated admin access even in explicit sandbox', async () => {
    await request(appFor({ NODE_ENV: 'test', EXCHANGE_MODE: 'sandbox' }))
      .get('/exchange-admin.html')
      .expect(302)
      .expect('Location', '/auth?reason=unauthenticated&redirect=%2Fexchange-admin');
  });
  test('fresh completed OTP requires signed integer, not a temporary challenge or backup', () => {
    const now = Date.UTC(2026, 11, 27, 19, 50),
      otp = { id: 'synthetic-admin', amr: ['otp'], auth_time: Math.floor(now / 1000) };
    expect(hasRecentOtp(otp, now)).toBe(true);
    expect(hasRecentOtp({ ...otp, requires2FA: true }, now)).toBe(false);
    expect(hasRecentOtp({ ...otp, purpose: 'password-reset' }, now)).toBe(false);
    expect(hasRecentOtp({ ...otp, amr: ['backup'] }, now)).toBe(false);
    expect(hasRecentOtp({ ...otp, auth_time: otp.auth_time - 901 }, now)).toBe(false);
    expect(hasRecentOtp({ ...otp, auth_time: otp.auth_time + 1 }, now)).toBe(false);
    expect(hasRecentOtp({ ...otp, auth_time: String(otp.auth_time) }, now)).toBe(false);
    expect(hasRecentOtp(null, now)).toBe(false);
    expect(hasRecentOtp({ amr: ['otp'] }, now)).toBe(false);
  });
  test('canonicalizes decoded aliases', () => {
    expect(canonicalPage('/%65xchange-admin.html')).toBe('/exchange-admin.html');
    expect(canonicalPage('/abc/../exchange')).toBe('/exchange');
    expect(sandboxEnabled({ NODE_ENV: 'production', EXCHANGE_MODE: 'sandbox' })).toBe(false);
  });
});

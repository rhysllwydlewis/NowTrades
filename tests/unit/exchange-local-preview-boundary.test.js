'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { JWT_SECRET } = require('../../middleware/auth');
const { canonicalPage, exchangePageBoundary } = require('../../middleware/exchangePages');
const {
  localPreviewRequestAllowed,
  localPreviewSameOriginRequest,
  localPreviewOnly,
  localPreviewUserAllowed,
  localPreviewIdentity,
} = require('../../middleware/exchangeLocalPreview');

jest.mock('../../db-unified', () => ({ findOne: jest.fn() }));
const db = require('../../db-unified');
const environment = {
  NODE_ENV: 'development',
  EXCHANGE_MODE: 'sandbox',
  EXCHANGE_LOCAL_PREVIEW: 'true',
  EXCHANGE_ADMIN_USER_IDS: 'local-staff',
  EXCHANGE_SANDBOX_USER_IDS: 'local-member',
};
const member = {
  id: 'local-member',
  email: 'member@example.invalid',
  role: 'customer',
  verified: true,
  twoFactorEnabled: true,
};
const staff = { ...member, id: 'local-staff', email: 'staff@example.invalid', role: 'admin' };
function claimsFor(user, extra = {}) {
  const now = Date.now();
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    amr: ['otp'],
    auth_time: Math.floor(now / 1000),
    auth_time_ms: now,
    ...extra,
  };
}
function signed(user, extra) {
  return jwt.sign(claimsFor(user, extra), JWT_SECRET);
}
function directRequest(overrides = {}) {
  return {
    socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 43123 },
    headers: { host: '127.0.0.1:43123' },
    ...overrides,
  };
}
function appFor(env = environment) {
  const app = express();
  app.use(cookieParser());
  app.use(exchangePageBoundary(env));
  app.use((_req, res) => res.send('ordinary handler'));
  return app;
}
function localPage(app, url, user, extra) {
  const result = request(app).get(url);
  return user ? result.set('Cookie', `token=${signed(user, extra)}`) : result;
}

beforeEach(() => db.findOne.mockReset());

describe('explicit local-only Exchange preview', () => {
  test('requires the exact marker, environment, direct loopback addresses and matching literal host', () => {
    expect(localPreviewRequestAllowed(directRequest(), environment)).toBe(true);
    expect(
      localPreviewRequestAllowed(
        directRequest({ headers: { host: 'localhost:43123' } }),
        environment
      )
    ).toBe(true);
    expect(
      localPreviewRequestAllowed(
        directRequest({
          socket: { localAddress: '::1', remoteAddress: '::1', localPort: 43123 },
          headers: { host: '[::1]:43123' },
        }),
        environment
      )
    ).toBe(true);
    for (const bad of [
      { NODE_ENV: 'production' },
      { NODE_ENV: 'test' },
      { EXCHANGE_MODE: 'disabled' },
      { EXCHANGE_LOCAL_PREVIEW: '1' },
      { EXCHANGE_LOCAL_PREVIEW: undefined },
    ]) {
      expect(localPreviewRequestAllowed(directRequest(), { ...environment, ...bad })).toBe(false);
    }
    for (const host of [
      'attacker.example.invalid:43123',
      '127.0.0.1.example.invalid:43123',
      '127.0.0.1:43124',
      '127.0.0.1',
      '127.0.0.1:043123',
      '127.0.0.1:65536',
      'localhost@127.0.0.1:43123',
      'localhost:43123,other',
    ]) {
      expect(localPreviewRequestAllowed(directRequest({ headers: { host } }), environment)).toBe(
        false
      );
    }
    for (const address of ['192.0.2.5', '0.0.0.0', '::', undefined]) {
      const socket = directRequest().socket;
      expect(
        localPreviewRequestAllowed(
          directRequest({ socket: { ...socket, localAddress: address } }),
          environment
        )
      ).toBe(false);
      expect(
        localPreviewRequestAllowed(
          directRequest({ socket: { ...socket, remoteAddress: address } }),
          environment
        )
      ).toBe(false);
    }
    for (const header of [
      'forwarded',
      'x-forwarded-for',
      'x-forwarded-host',
      'x-forwarded-proto',
      'x-real-ip',
    ]) {
      expect(
        localPreviewRequestAllowed(
          directRequest({ headers: { host: '127.0.0.1:43123', [header]: '127.0.0.1' } }),
          environment
        )
      ).toBe(false);
    }
  });

  test('refuses sibling loopback ports and foreign origins or fetch metadata, except direct entry navigation', () => {
    const headers = directRequest().headers;
    const withHeaders = values => directRequest({ headers: { ...headers, ...values } });
    expect(
      localPreviewRequestAllowed(withHeaders({ origin: 'http://127.0.0.1:43123' }), environment)
    ).toBe(true);
    for (const origin of [
      'http://127.0.0.1:43124',
      'http://localhost:43123',
      'https://127.0.0.1:43123',
      'null',
      '',
    ]) {
      expect(localPreviewRequestAllowed(withHeaders({ origin }), environment)).toBe(false);
    }
    for (const site of ['same-site', 'cross-site', 'unknown']) {
      expect(localPreviewRequestAllowed(withHeaders({ 'sec-fetch-site': site }), environment)).toBe(
        false
      );
    }
    const navigation = directRequest({
      method: 'GET',
      url: '/exchange?from=local',
      headers: {
        ...headers,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    });
    expect(localPreviewSameOriginRequest(navigation)).toBe(false);
    expect(localPreviewRequestAllowed(navigation, environment)).toBe(true);
    for (const bad of [
      { url: '/api/v1/auth/me' },
      { method: 'POST' },
      { method: 'OPTIONS' },
      { headers: { ...navigation.headers, 'sec-fetch-dest': 'iframe' } },
      { headers: { ...navigation.headers, 'sec-fetch-site': 'unknown' } },
      { headers: { ...navigation.headers, origin: 'http://127.0.0.1:43124' } },
    ]) {
      expect(localPreviewRequestAllowed({ ...navigation, ...bad }, environment)).toBe(false);
    }
  });

  test('early app gate prevents CORS from exposing either ordinary account or Exchange records', async () => {
    const prior = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
    Object.assign(process.env, environment);
    const reached = jest.fn();
    const app = express()
      .use(localPreviewOnly)
      .use((req, res) => {
        reached(req.path);
        res.set('Access-Control-Allow-Origin', req.get('Origin') || '*');
        res.json({ fictionalPrivateField: true });
      });
    try {
      for (const route of [
        '/api/v1/auth/me',
        '/api/exchange/v1/workspace',
        '/api/v1/me/2fa/status',
      ]) {
        const rejected = await request(app)
          .get(route)
          .set('Origin', 'http://127.0.0.1:43124')
          .expect(404);
        expect(rejected.headers['access-control-allow-origin']).toBeUndefined();
        await request(app)
          .options(route)
          .set('Origin', 'https://external.example.invalid')
          .expect(404);
        await request(app).get(route).set('Sec-Fetch-Site', 'same-site').expect(404);
      }
      expect(reached).not.toHaveBeenCalled();
      await request(app).get('/api/v1/auth/me').set('Sec-Fetch-Site', 'same-origin').expect(200);
      expect(reached).toHaveBeenCalledTimes(1);
    } finally {
      for (const [key, value] of Object.entries(prior)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  test('private navigation targets use current verified, unrestricted explicit identities', async () => {
    expect(localPreviewUserAllowed(member, environment)).toBe('/exchange');
    expect(localPreviewUserAllowed(staff, environment)).toBe('/exchange-admin');
    expect(localPreviewUserAllowed({ ...staff, role: 'customer' }, environment)).toBeNull();
    expect(localPreviewUserAllowed({ ...member, id: 'ordinary' }, environment)).toBeNull();
    expect(localPreviewUserAllowed({ ...member, verified: false }, environment)).toBeNull();
    expect(localPreviewUserAllowed({ ...member, banned: true }, environment)).toBeNull();
    expect(localPreviewUserAllowed({ ...member, suspended: true }, environment)).toBeNull();
    const lookup = jest.fn().mockResolvedValue(member);
    const req = directRequest({ cookies: { token: signed(member) } });
    expect(await localPreviewIdentity(req, environment, lookup)).toMatchObject({
      user: member,
      target: '/exchange',
    });
    expect(lookup).toHaveBeenCalledWith(member.id);
    expect(
      await localPreviewIdentity(
        directRequest({ cookies: { token: signed(member, { amr: ['pwd'] }) } }),
        environment,
        lookup
      )
    ).toBeNull();
    // A genuinely unenrolled current account can discover its reauthentication target.
    lookup.mockResolvedValue({ ...member, twoFactorEnabled: false });
    expect(
      await localPreviewIdentity(
        directRequest({ cookies: { token: signed(member, { amr: ['pwd'] }) } }),
        environment,
        lookup
      )
    ).toMatchObject({ target: '/exchange' });
    lookup.mockResolvedValue(member);
    lookup.mockClear();
    expect(
      await localPreviewIdentity(
        directRequest({ cookies: { token: signed(member, { requires2FA: true }) } }),
        environment,
        lookup
      )
    ).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(
      await localPreviewIdentity(
        { ...req, headers: { host: 'non-loopback.example.invalid:43123' } },
        environment,
        lookup
      )
    ).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockResolvedValue(staff);
    expect(await localPreviewIdentity(req, environment, lookup)).toBeNull();
  });

  test('local HTML refuses external host, forwarding and accidental production/local-test mode', async () => {
    for (const mode of ['production', 'test']) {
      await localPage(appFor({ ...environment, NODE_ENV: mode }), '/exchange').expect(404);
    }
    const app = appFor();
    await request(app).get('/exchange').set('Host', 'other.example.invalid').expect(404);
    await request(app).get('/exchange-admin.html').set('X-Forwarded-For', '127.0.0.1').expect(404);
    await request(app).post('/exchange').expect(404);
    await request(app).get('/ordinary').expect(200, 'ordinary handler');
    expect(db.findOne).not.toHaveBeenCalled();
  });

  test('guest is redirected to a canonical scoped sign-in; allowlisted regular session requires real OTP', async () => {
    const app = appFor();
    for (const route of ['/exchange', '/exchange.html', '/%65xchange.html']) {
      await localPage(app, route)
        .expect(302)
        .expect('Location', '/auth?reason=unauthenticated&redirect=%2Fexchange')
        .expect('Cache-Control', 'private, no-store')
        .expect('X-Robots-Tag', /noindex/);
    }
    await localPage(app, '/exchange-admin.html')
      .expect(302)
      .expect('Location', '/auth?reason=unauthenticated&redirect=%2Fexchange-admin');
    db.findOne.mockResolvedValue({ ...member, twoFactorEnabled: false });
    await localPage(app, '/exchange', member, { amr: ['pwd'] })
      .expect(302)
      .expect('Location', '/auth?reason=unauthenticated&redirect=%2Fexchange&reauth=exchange');
    db.findOne.mockResolvedValue(member);
    await localPage(app, '/exchange', member, { amr: ['backup'] })
      .expect(302)
      .expect('Location', /reauth=exchange/);
    await localPage(app, '/exchange', member)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    await localPage(app, '/exchange-admin', member).expect(404);
    db.findOne.mockResolvedValue(staff);
    await localPage(app, '/exchange-admin', staff).expect(200);
    await localPage(app, '/exchange', staff).expect(404);
  });

  test('signed unlisted, changed, suspended, unverified or deleted users never see private pages', async () => {
    const app = appFor();
    for (const stored of [
      { ...member, id: 'not-allowlisted' },
      { ...member, suspended: true },
      { ...member, verified: false },
      null,
    ]) {
      db.findOne.mockResolvedValue(stored);
      await localPage(app, '/exchange', member).expect(404);
    }
    db.findOne.mockResolvedValue({
      ...member,
      twoFactorChangedAt: new Date(Date.now() + 60000).toISOString(),
    });
    await localPage(app, '/exchange', member).expect(404);
    db.findOne.mockRejectedValue(new Error('storage offline'));
    await localPage(app, '/exchange', member).expect(503);
  });

  test('Windows-equivalent paths are gated before public static handling, including ambiguous short aliases', async () => {
    const variants = [
      ['/%5cexchange.html', '/exchange.html'],
      ['/folder%5c..%5cexchange.html', '/exchange.html'],
      ['/exchange.html.', '/exchange.html'],
      ['/exchange.html%20', '/exchange.html'],
      ['/exchange.html%3a%3a%24DATA', '/exchange.html'],
      ['/exchange-admin.html%20.', '/exchange-admin.html'],
      ['/nested%5c..%5cEXCHANGE-ADMIN.HTML', '/exchange-admin.html'],
    ];
    for (const [route, target] of variants) {
      expect(canonicalPage(route)).toBe(target);
      await localPage(appFor({ NODE_ENV: 'production', EXCHANGE_MODE: 'sandbox' }), route).expect(
        404
      );
      await localPage(appFor(), route)
        .expect(302)
        .expect('Location', target.includes('-admin') ? /exchange-admin$/ : /exchange$/);
    }
    for (const route of ['/EXCHAN~1.HTM', '/exchan~5.html', '/EXCHAN~2.HTM%20']) {
      await localPage(appFor(), route).expect(404);
      await localPage(appFor({ NODE_ENV: 'production', EXCHANGE_MODE: 'disabled' }), route).expect(
        404
      );
    }
    expect(db.findOne).not.toHaveBeenCalled();
  });

  test('ordinary synthetic development and test preview shells are unchanged when marker is absent', async () => {
    for (const nodeEnv of ['development', 'test']) {
      await localPage(appFor({ NODE_ENV: nodeEnv, EXCHANGE_MODE: 'sandbox' }), '/exchange').expect(
        200
      );
    }
  });
});

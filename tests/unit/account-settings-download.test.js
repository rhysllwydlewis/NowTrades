'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const suffix = '@fixture.invalid';
const ada = {
  id: 'sample-a',
  email: `Ada${suffix}`,
  role: 'customer',
  firstName: 'Ada',
  phone: 'fixture phone A',
  notify: false,
  privateExample: 'not profile data',
  verified: true,
};
const kit = {
  id: 'sample-b',
  emailVerified: true,
  email: `kit${suffix}`,
  role: 'supplier',
  firstName: 'Kit',
  notify_account: false,
  emailPrefs: { actionPrompts: { missingPhotos: false } },
  communityNotificationPreferences: { email: 'daily' },
};
const mockDb = { findOne: jest.fn() };
jest.mock('../../db-unified', () => mockDb);

const { JWT_SECRET } = require('../../middleware/auth');
const settingsRouter = require('../../routes/settings');
const app = express();
app.use(cookieParser());
app.use('/api/me/settings', settingsRouter);
const session = user =>
  `token=${jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '5m' })}`;
const route = '/api/me/settings/download';

beforeEach(() => {
  mockDb.findOne.mockReset().mockImplementation(async (name, filter) => {
    if (name === 'users') {
      return [ada, kit].find(user => user.id === filter.id) || null;
    }
    if (name === 'newsletterSubscribers' && filter.email === ada.email.toLowerCase()) {
      return { status: 'active', confirmToken: 'fixture-not-in-copy' };
    }
    return null;
  });
});

it.each([ada, kit])(
  'downloads only the current account’s selected fields and effective preferences ($id)',
  async user => {
    const result = await request(app)
      .get(route)
      .set('Cookie', session(user))
      .set('X-Settings-Account', user.id)
      .expect(200);
    expect(result.headers['cache-control']).toMatch(/private, no-store/);
    expect(result.headers['content-disposition']).toBe(
      'attachment; filename="nowtrades-account-settings.json"'
    );
    expect(result.type).toBe('application/json');
    expect(result.body.format).toBe('nowtrades.account-settings.v1');
    expect(new Date(result.body.exportedAt).toISOString()).toBe(result.body.exportedAt);
    expect(result.body.profile).toEqual({
      id: user.id,
      role: user.role,
      firstName: user.firstName,
      lastName: null,
      name: null,
      email: user.email,
      phone: user.phone || null,
      location: null,
      postcode: null,
    });
    const settings = await request(app)
      .get('/api/me/settings')
      .set('Cookie', session(user))
      .expect(200);
    expect(result.body.preferences).toEqual(settings.body);
    expect(result.body.preferences).toMatchObject({
      notify: false,
      emailPrefs: { actionPrompts: { missingPhotos: user === ada } },
      newsletterStatus: user === ada ? 'active' : 'not-subscribed',
      communityDigestCadence: user === ada ? 'weekly' : 'daily',
    });
    expect(result.text).not.toContain('fixture-not-in-copy');
    expect(mockDb.findOne.mock.calls).toEqual(
      expect.arrayContaining([
        ['users', { id: user.id }, { throwOnError: true }],
        ['newsletterSubscribers', { email: user.email.toLowerCase() }, { throwOnError: true }],
      ])
    );
    expect(
      mockDb.findOne.mock.calls.every(([name]) => ['users', 'newsletterSubscribers'].includes(name))
    ).toBe(true);
  }
);

it('requires sign-in and will not download from an out-of-date settings tab', async () => {
  for (const res of [
    await request(app).get(route).set('Accept', 'application/json').expect(401),
    await request(app)
      .get(route)
      .set('Cookie', session(kit))
      .set('X-Settings-Account', ada.id)
      .expect(409),
  ]) {
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.body.profile).toBeUndefined();
  }
});

it('does not return a partial download when newsletter preferences cannot be read', async () => {
  mockDb.findOne.mockImplementation((name, _filter, options = {}) => {
    if (name === 'users') {
      return Promise.resolve(ada);
    }
    if (options.throwOnError) {
      throw new Error('fixture read interrupted');
    }
    return null; // db-unified otherwise masks a storage error as an absent subscriber.
  });
  const res = await request(app).get(route).set('Cookie', session(ada)).expect(503);
  expect(res.headers['content-disposition']).toBeUndefined();
  expect(res.body.profile).toBeUndefined();
});

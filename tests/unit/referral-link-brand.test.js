'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'fixture-referrer' };
    next();
  },
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(async () => ({ referralCode: 'FIXTURE' })),
  find: jest.fn(async () => []),
}));

const app = express().use('/referrals', require('../../routes/referrals'));

test('referral links use NowTrades unless an origin has been explicitly configured', async () => {
  const original = process.env.BASE_URL;
  try {
    delete process.env.BASE_URL;
    const defaultLink = await request(app).get('/referrals').expect(200);
    expect(defaultLink.body.referralLink).toBe('https://nowtrades.com?ref=FIXTURE');
    process.env.BASE_URL = 'https://instance.example.test';
    const configuredLink = await request(app).get('/referrals').expect(200);
    expect(configuredLink.body.referralLink).toBe('https://instance.example.test?ref=FIXTURE');
  } finally {
    if (original === undefined) {
      delete process.env.BASE_URL;
    } else {
      process.env.BASE_URL = original;
    }
  }
});

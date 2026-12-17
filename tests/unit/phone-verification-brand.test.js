'use strict';

const express = require('express');
const request = require('supertest');

const mockSend = jest.fn(async () => ({ sid: 'synthetic-delivery' }));
jest.mock('twilio', () => () => ({ messages: { create: mockSend } }));
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'synthetic-user' };
    next();
  },
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  writeLimiter: (_req, _res, next) => next(),
  phoneVerifyLimiter: (_req, _res, next) => next(),
}));
jest.mock('../../db-unified', () => ({ updateOne: jest.fn(async () => true) }));

test('normal verification SMS uses NowTrades copy and keeps the configured sender and recipient', async () => {
  const originalEnv = process.env;
  try {
    process.env = {
      ...originalEnv,
      TWILIO_ACCOUNT_SID: 'synthetic-account',
      TWILIO_AUTH_TOKEN: 'synthetic-token',
      TWILIO_PHONE_NUMBER: '+447700900001',
    };
    const router = require('../../routes/phoneVerification');
    const app = express().use(express.json()).use('/api/me/phone', router);
    const phoneNumber = '+447700900002';
    const res = await request(app).post('/api/me/phone/send-code').send({ phoneNumber });
    expect(res.body).toMatchObject({ ok: true, expiresIn: 600 });
    expect(mockSend).toHaveBeenCalledWith({
      body: expect.stringMatching(/^Your NowTrades verification code is: \d{6}$/),
      from: '+447700900001',
      to: phoneNumber,
    });
  } finally {
    process.env = originalEnv;
  }
});

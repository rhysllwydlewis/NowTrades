'use strict';

const express = require('express');
const request = require('supertest');

const paths = [
  '/api/v2/webhooks/stripe',
  '/api/v2/subscriptions/webhooks/stripe',
  '/api/v1/payments/webhook',
];

describe('signed Stripe delivery through all three public route paths', () => {
  const previous = process.env.STRIPE_WEBHOOK_SECRET;
  const signed = {
    id: 'evt_synthetic_invoice',
    type: 'invoice.paid',
    data: { object: { id: 'in_synthetic' } },
  };
  const context = { webhooks: { constructEvent: jest.fn(() => signed) } };
  const handle = jest.fn();
  let app;

  beforeAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic_fixture';
    jest.doMock('stripe', () => jest.fn(() => context));
    jest.doMock('../../utils/previewSafety', () => ({
      ...jest.requireActual('../../utils/previewSafety'),
      getSafeStripeSecretKey: () => 'sk_test_synthetic_fixture',
    }));
    jest.doMock('../../webhooks/stripeWebhookHandler', () => ({ processWebhookEvent: handle }));
    app = express();
    app.use('/api/v2', require('../../routes/subscriptions-v2'));
    app.use('/api/v1/payments', require('../../routes/payments'));
  });
  afterAll(() => {
    if (previous === undefined) {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_WEBHOOK_SECRET = previous;
    }
  });
  beforeEach(() => jest.clearAllMocks());

  test.each(paths)(
    '%s accepts a verified event and passes its configured provider client',
    async path => {
      const body = JSON.stringify(signed);
      const response = await request(app)
        .post(path)
        .set('content-type', 'application/json')
        .set('stripe-signature', 'synthetic-signed')
        .send(body);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ received: true });
      expect(context.webhooks.constructEvent).toHaveBeenCalledWith(
        Buffer.from(body),
        'synthetic-signed',
        'whsec_synthetic_fixture'
      );
      expect(handle).toHaveBeenCalledWith(signed, { stripe: context });
    }
  );

  test.each(paths)(
    '%s gives a retryable failure without disclosing internal billing context',
    async path => {
      handle.mockRejectedValueOnce(new Error('internal provider detail'));
      const response = await request(app)
        .post(path)
        .set('content-type', 'application/json')
        .set('stripe-signature', 'synthetic-signed')
        .send(JSON.stringify(signed));
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: 'Webhook processing failed' });
    }
  );
});

describe('older dashboard billing button', () => {
  const { mountLegacyBilling } = require('../../routes/legacy-billing');
  test('retains its URL response shape but opens plan selection without creating a session', async () => {
    const app = express();
    const authRequired = jest.fn((_req, _res, next) => next());
    const csrfProtection = jest.fn((_req, _res, next) => next());
    mountLegacyBilling(app, { authRequired, csrfProtection });
    await request(app).post('/api/v1/billing/checkout').send({}).expect(200, {
      url: '/supplier/subscription',
      code: 'PLAN_SELECTION_REQUIRED',
    });
    expect(authRequired).toHaveBeenCalledTimes(1);
    expect(csrfProtection).toHaveBeenCalledTimes(1);
  });
});

describe('trade plan checkout is supplier-only', () => {
  const cases = [
    '/api/v2/subscriptions/create-checkout-session',
    '/api/v1/payments/create-checkout-session',
  ];
  test.each(cases)(
    '%s does not send a customer account to a trade billing provider',
    async path => {
      let app;
      jest.isolateModules(() => {
        const actual = jest.requireActual('../../middleware/auth');
        jest.doMock('../../middleware/auth', () => ({
          ...actual,
          authRequired: (req, _res, next) => {
            req.user = { id: 'synthetic-customer', role: 'customer' };
            next();
          },
        }));
        app = express();
        app.use('/api/v2/subscriptions', require('../../routes/subscriptions-v2'));
        app.use('/api/v1/payments', require('../../routes/payments'));
      });
      await request(app)
        .post(path)
        .set('Accept', 'application/json')
        .send({ planId: 'pro', billingInterval: 'month' })
        .expect(403)
        .expect(res => expect(res.body.message).toMatch(/requires supplier role/i));
    }
  );
});

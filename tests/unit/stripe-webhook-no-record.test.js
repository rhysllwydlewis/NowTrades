'use strict';

/**
 * A raw event snapshot is not provider proof. Mutating handlers reject it without storage writes,
 * and notification-only handlers tolerate missing records. Untrusted IDs cannot forge log lines.
 */

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../../utils/postmark', () => ({ sendMail: jest.fn(), sendTemplate: jest.fn() }));
jest.mock('../../services/subscriptionService', () => ({
  getSubscriptionByStripeId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../services/paymentService', () => ({
  getPaymentByStripeId: jest.fn().mockResolvedValue(null),
  updatePaymentRecord: jest.fn(),
}));
jest.mock('../../db-unified', () => ({
  read: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  insertOne: jest.fn(),
  updateOne: jest.fn(),
  write: jest.fn(),
}));

const logger = require('../../utils/logger');
const paymentService = require('../../services/paymentService');
const handlers = require('../../webhooks/stripeWebhookHandler');

const FORGED = 'evt_1\nFORGED LINE';

const allLogged = () =>
  [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls]
    .flat()
    .filter(arg => typeof arg === 'string');

beforeEach(() => {
  jest.clearAllMocks();
});

describe.each([
  ['handleInvoiceUpcoming', { id: FORGED, subscription: 'sub_x' }],
  ['handleSubscriptionTrialWillEnd', { id: FORGED, customer: 'cus_x' }],
])('%s', (name, event) => {
  test('reminder stops cleanly when no matching subscription exists', async () => {
    await expect(handlers[name](event)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
    expect(allLogged().every(line => !/[\r\n]/.test(line))).toBe(true);
  });
});
describe.each([
  ['handleInvoiceCreated', { id: FORGED, subscription: 'sub_x' }],
  ['handleInvoicePaymentSucceeded', { id: FORGED, subscription: 'sub_x' }],
  ['handleInvoicePaymentFailed', { id: FORGED, subscription: 'sub_x' }],
  ['handleSubscriptionUpdated', { id: FORGED, customer: 'cus_x' }],
  ['handleSubscriptionCreated', { id: FORGED, customer: 'cus_x' }],
  ['handleSubscriptionDeleted', { id: FORGED, customer: 'cus_x' }],
  ['handleCheckoutSessionCompleted', { id: FORGED }],
  ['handlePaymentIntentSucceeded', { id: FORGED }],
  ['handlePaymentIntentFailed', { id: FORGED }],
  ['handleChargeRefunded', { id: FORGED, payment_intent: 'pi_1' }],
])('%s', (name, event) => {
  test('requires verified provider context; logs safely and cannot mutate from raw snapshot', async () => {
    await expect(handlers[name](event)).rejects.toThrow(/provider/i);
    expect(logger.warn).toHaveBeenCalled();
    expect(require('../../db-unified').updateOne).not.toHaveBeenCalled();
    expect(paymentService.updatePaymentRecord).not.toHaveBeenCalled();
    expect(allLogged().every(line => !/[\r\n]/.test(line))).toBe(true);
  });
});

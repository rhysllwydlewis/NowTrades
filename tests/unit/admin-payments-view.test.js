'use strict';

const fs = require('fs');
const path = require('path');
const {
  GROUPS,
  buildPaymentsView,
  paymentAmount,
  planKey,
  refundedPounds,
  statusGroup,
} = require('../../services/adminPaymentsView');

const ROOT = path.join(__dirname, '../..');
const source = relativePath => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
const NOW = new Date('2026-10-28T10:00:00Z');

describe('statusGroup', () => {
  it.each([
    ['succeeded', GROUPS.PAID],
    ['success', GROUPS.PAID],
    ['completed', GROUPS.PAID],
    ['pending', GROUPS.PENDING],
    ['failed', GROUPS.FAILED],
    ['canceled', GROUPS.FAILED],
    ['refunded', GROUPS.REFUNDED],
    ['disputed', GROUPS.DISPUTED],
    ['chargeback', GROUPS.DISPUTED],
  ])('%s is %s', (status, group) => {
    expect(statusGroup(status)).toBe(group);
  });

  it('treats anything unrecognised, or missing, as pending (not money yet)', () => {
    expect(statusGroup('requires_action')).toBe(GROUPS.PENDING);
    expect(statusGroup(undefined)).toBe(GROUPS.PENDING);
  });
});

describe('planKey', () => {
  it.each([
    ['pro', 'month', 'pro_monthly'],
    ['pro', 'year', 'pro_yearly'],
    ['pro_plus', 'month', 'pro_plus_monthly'],
    ['pro_plus', 'year', 'pro_plus_yearly'],
    ['pro_yearly', undefined, 'pro_yearly'],
    ['pro_plus_monthly', undefined, 'pro_plus_monthly'],
    ['Professional Plus', 'yearly', 'pro_plus_yearly'],
  ])('%s / %s is %s', (plan, interval, expected) => {
    expect(planKey(plan, interval)).toBe(expected);
  });

  it('is null for free, empty or unknown plans', () => {
    expect(planKey('free', 'month')).toBeNull();
    expect(planKey('', 'month')).toBeNull();
    expect(planKey('gold', 'month')).toBeNull();
  });
});

describe('amounts', () => {
  it('uses the payment own amount, then the paid invoice it settled, else null', () => {
    const invoices = new Map([['pi_1', 129]]);
    expect(paymentAmount({ amount: 20, stripePaymentId: 'pi_1' }, invoices)).toBe(20);
    expect(paymentAmount({ amount: 0, stripePaymentId: 'pi_1' }, invoices)).toBe(129);
    expect(paymentAmount({ amount: 0, stripePaymentId: 'cs_x' }, invoices)).toBeNull();
  });

  it('a refund with no recorded amount is the whole payment; a bigger one is capped', () => {
    expect(refundedPounds({ metadata: {} }, 20)).toBe(20);
    expect(refundedPounds({ metadata: { refundAmount: 5 } }, 20)).toBe(5);
    expect(refundedPounds({ metadata: { refundAmount: 50 } }, 20)).toBe(20);
    expect(refundedPounds({ metadata: {} }, null)).toBe(0);
  });
});

describe('buildPaymentsView with the records Stripe checkout really creates', () => {
  const users = [{ id: 'u1', name: 'Ada Lovelace', email: 'ada@example.test' }];
  const payments = [
    // subscription checkout: amount 0 on the payment, keyed by the session id
    {
      id: 'pay_1',
      userId: 'u1',
      stripePaymentId: 'cs_1',
      amount: 0,
      currency: 'gbp',
      status: 'succeeded',
      type: 'subscription',
      metadata: { planId: 'pro_plus', billingInterval: 'year', sessionId: 'cs_1' },
      createdAt: '2026-10-20T00:00:00Z',
    },
    {
      id: 'pay_2',
      userId: 'u1',
      stripePaymentId: 'cs_2',
      amount: 0,
      status: 'pending',
      metadata: { planId: 'pro', billingInterval: 'month' },
      createdAt: '2026-10-21T00:00:00Z',
    },
    {
      id: 'pay_3',
      currency: 'gbp',
      userId: 'u1',
      stripePaymentId: 'pi_3',
      amount: 20,
      status: 'refunded',
      metadata: {
        planId: 'pro',
        refundAmount: 5,
        refundHistory: [{ fromMinor: 0, toMinor: 500, date: '2026-10-25T00:00:00Z' }],
      },
      createdAt: '2026-09-02T00:00:00Z',
    },
    {
      id: 'pay_4',
      userId: 'gone',
      status: 'failed',
      metadata: {},
      createdAt: '2026-10-22T00:00:00Z',
    },
  ];
  const invoices = [
    {
      status: 'paid',
      currency: 'gbp',
      amount: 129,
      stripePaymentIntentId: 'cs_1',
      paidAt: '2026-10-20T00:00:00Z',
    },
    { status: 'open', amount: 50, stripePaymentIntentId: 'cs_2' },
  ];
  const subscriptions = [
    { status: 'active', plan: 'pro_plus', billingInterval: 'year' },
    { status: 'canceled', plan: 'pro' },
    { status: 'trialing', plan: 'pro', billingInterval: 'month' },
    { status: 'past_due', plan: 'pro' },
  ];
  const view = buildPaymentsView({ payments, users, invoices, subscriptions, now: NOW });
  const byId = Object.fromEntries(view.items.map(item => [item.id, item]));

  it('shows the customer, plan, amount and status group of a real payment', () => {
    expect(byId.pay_1).toMatchObject({
      customerName: 'Ada Lovelace',
      customerEmail: 'ada@example.test',
      planId: 'pro_plus_yearly',
      planName: 'Pro+ Yearly',
      amount: 129,
      statusGroup: 'paid',
    });
  });

  it('shows an unknown customer as nobody rather than breaking, and a missing plan as null', () => {
    expect(byId.pay_4).toMatchObject({ customerName: null, planId: null, statusGroup: 'failed' });
  });

  it('leaves the amount unknown (null) when only an unmatched invoice holds it', () => {
    expect(byId.pay_2.amount).toBeNull();
  });

  it('sorts newest first', () => {
    expect(view.items.map(item => item.id)).toEqual(['pay_4', 'pay_2', 'pay_1', 'pay_3']);
  });

  it('counts revenue from paid invoices and own amounts, less refunds; pending and open count for nothing', () => {
    // 129 (paid invoice) + 20 (payment with its own amount) - 5 (refund)
    expect(view.summary.totalRevenue).toBe(144);
    expect(view.summary.refundedTotal).toBe(5);
    expect(view.summary.monthRevenue).toBe(124);
    expect(view.summary.revenueByMonth).toEqual({ '2026-10': 124, '2026-09': 20 });
  });

  it('counts active subscriptions from subscriptions, not payments', () => {
    expect(view.summary.activeSubscriptions).toBe(2);
    expect(view.summary.totalTransactions).toBe(4);
    expect(view.summary.paidCount).toBe(1);
    expect(view.summary.pendingCount).toBe(1);
    expect(view.summary.planDistribution).toEqual({ pro_plus_yearly: 1, pro_monthly: 1 });
  });

  it('copes with nothing at all', () => {
    const empty = buildPaymentsView({ payments: [], users: [], invoices: [], subscriptions: [] });
    expect(empty.items).toEqual([]);
    expect(empty.summary).toMatchObject({ totalRevenue: 0, activeSubscriptions: 0 });
  });

  it('does not let float addition leave stray pence', () => {
    const result = buildPaymentsView({
      payments: [],
      users: [],
      subscriptions: [],
      invoices: [
        { status: 'paid', currency: 'gbp', amount: 0.1, paidAt: '2026-10-01T00:00:00Z' },
        { status: 'paid', currency: 'gbp', amount: 0.2, paidAt: '2026-10-02T00:00:00Z' },
      ],
      now: NOW,
    });
    expect(result.summary.totalRevenue).toBe(0.3);
  });
});

describe('provider-linked revenue and refunds', () => {
  const paid = (overrides = {}) => ({
    stripeInvoiceId: 'in_1',
    userId: 'u1',
    status: 'paid',
    currency: 'gbp',
    amount: 29,
    paidAmount: 29,
    paidAt: '2026-10-01T00:00:00Z',
    ...overrides,
  });
  const payment = (overrides = {}) => ({
    id: 'pay_1',
    userId: 'u1',
    stripePaymentId: 'cs_1',
    type: 'subscription',
    currency: 'gbp',
    amount: 29,
    status: 'succeeded',
    metadata: {
      sessionId: 'cs_1',
      providerInvoiceId: 'in_1',
      providerPaymentStatus: 'paid',
      subscriptionId: 'sub_1',
    },
    createdAt: '2026-10-01T00:00:00Z',
    ...overrides,
  });
  const view = (payments, invoices) =>
    buildPaymentsView({ payments, users: [], invoices, subscriptions: [], now: NOW });
  it('counts an invoice once even if checkout has a different provider payment reference and invoices were duplicated', () => {
    const invoices = [paid(), paid({ updatedAt: '2026-10-02T00:00:00Z' })];
    expect(view([payment()], invoices).summary.totalRevenue).toBe(29);
  });
  it('waits for the authoritative invoice for a subscription checkout, never records checkout total as a second receipt', () => {
    expect(view([payment()], []).summary.totalRevenue).toBe(0);
    expect(view([payment()], [paid({ paidAmount: 0 })]).summary.totalRevenue).toBe(0);
  });
  it('deducts a verified partial renewal refund once; the renewal payment is not revenue again', () => {
    const p = payment({
      stripePaymentId: 'pi_renew',
      amount: 29,
      status: 'partially_refunded',
      metadata: {
        providerInvoiceIds: ['in_1'],
        refundAmount: 5,
        refundHistory: [{ fromMinor: 0, toMinor: 500, date: '2026-10-15T00:00:00Z' }],
      },
    });
    const invoice = paid({
      invoicePaymentAllocations: [{ paymentIntentId: 'pi_renew', amountPaid: 29 }],
    });
    expect(view([p], [invoice]).summary).toMatchObject({
      totalRevenue: 24,
      refundedTotal: 5,
      monthRevenue: 24,
    });
  });
  it('counts only any unmatched part of a charge allocated to multiple invoices', () => {
    const p = payment({ stripePaymentId: 'pi_split', amount: 40, metadata: {} });
    const first = paid({
      amount: 15,
      paidAmount: 15,
      invoicePaymentAllocations: [{ paymentIntentId: 'pi_split', amountPaid: 15 }],
    });
    const second = paid({
      stripeInvoiceId: 'in_2',
      amount: 25,
      paidAmount: 25,
      invoicePaymentAllocations: [{ paymentIntentId: 'pi_split', amountPaid: 25 }],
    });
    expect(view([p], [first]).summary.totalRevenue).toBe(40);
    expect(view([p], [first, second]).summary.totalRevenue).toBe(40);
  });
  it('does not assign another account’s invoice value to a payment; distinguishes zero trial from unknown', () => {
    const p = payment({ amount: 0, userId: 'u2' });
    expect(view([p], [paid()]).items[0].amount).toBeNull();
    expect(
      view([payment({ amount: 0, metadata: { providerPaymentStatus: 'no_payment_required' } })], [])
        .items[0].amount
    ).toBe(0);
  });
  it('keeps unknown-date cumulative refunds in all-time net without inventing a historical date', () => {
    const p = payment({
      stripePaymentId: 'pi_renew',
      amount: 29,
      status: 'partially_refunded',
      metadata: {
        refundAmount: 12,
        refundedAt: '2026-10-15T00:00:00Z',
        refundHistory: [
          { fromMinor: 500, toMinor: 900, date: '2026-10-20T00:00:00Z' },
          { fromMinor: 500, toMinor: 900, date: '2026-11-20T00:00:00Z' },
          { fromMinor: 900, toMinor: 1200, date: 'not a date' },
        ],
      },
    });
    expect(view([p], []).summary).toMatchObject({
      totalRevenue: 17,
      refundedTotal: 12,
      undatedRefundTotal: 8,
      monthRevenue: 25,
      revenueByMonth: { '2026-10': 25 },
    });
  });
  it('does not invent a full refund when a partial refund amount is unavailable', () => {
    expect(refundedPounds({ status: 'partially_refunded', metadata: {} }, 29)).toBe(0);
  });
});

describe('the Payments page', () => {
  const page = source('public/assets/js/pages/admin-payments-init.js');
  // Payments is a tab of the Analytics page (it was /admin-payments)
  const html = source('public/admin-analytics.html');

  it('reads the fields real records have, not supplierId / planId / total / "success"', () => {
    expect(page).not.toMatch(/payment\.supplierId|payment\.total|=== 'success'|=== 'completed'/);
    expect(page).toMatch(/payment\.statusGroup === currentFilters\.status/);
    expect(page).toMatch(/payment\.customerName/);
  });

  it('no longer fetches every supplier just to look names up', () => {
    expect(page).not.toMatch(/api\/admin\/suppliers/);
  });

  it('takes the headline numbers from the server and does not count pending payments as revenue', () => {
    expect(page).toMatch(/summary\.activeSubscriptions|stats\.activeSubscriptions/);
    expect(page).not.toMatch(/status === 'pending'\s*\)\s*\{\s*stats\.totalRevenue/);
  });

  it('the filter options match the status groups, and the table says Customer', () => {
    for (const group of ['paid', 'pending', 'failed', 'refunded', 'disputed']) {
      expect(html).toContain(`<option value="${group}">`);
    }
    expect(html).toContain('<th>Customer</th>');
    expect(html).not.toContain('<th>Supplier</th>');
    expect(html).toContain('payment-status--refunded');
    const fingerprint = require('node:crypto')
      .createHash('sha256')
      .update(page)
      .digest('hex')
      .slice(0, 12);
    expect(html).toContain(`admin-payments-init.js?v=${fingerprint}`);
  });
});

describe('recorded local receipt period and currency evidence', () => {
  const view = (invoices, payments = []) =>
    buildPaymentsView({
      invoices,
      payments,
      users: [],
      subscriptions: [{ status: 'active', plan: 'pro' }],
      now: new Date('2027-01-15T00:00:00Z'),
    });
  const invoice = (amount, date, currency = 'gbp') => ({
    status: 'paid',
    amount,
    paidAt: date,
    currency,
  });

  test('all-recorded net and dated UTC calendar month reconcile to the confirmed paid invoices', () => {
    const result = view(
      [
        invoice(100, '2026-12-20T00:00:00Z'),
        invoice(25, '2027-01-03T00:00:00Z'),
        invoice(10, '2026-11-30T00:00:00Z'),
      ],
      [
        {
          id: 'fixture-refund',
          status: 'partially_refunded',
          currency: 'gbp',
          amount: 10,
          createdAt: '2026-12-31T23:59:59Z',
          metadata: {
            refundAmount: 5,
            refundHistory: [{ fromMinor: 0, toMinor: 500, date: '2027-01-01T00:00:00Z' }],
          },
        },
      ]
    );
    expect(result.summary).toMatchObject({
      revenueBasis: {
        source: 'local_ledger',
        calendarMonthUtc: '2027-01',
        currency: 'gbp',
        status: 'confirmed',
      },
      totalRevenue: 140,
      monthRevenue: 20,
      refundedTotal: 5,
      revenueByMonth: { '2026-11': 10, '2026-12': 110, '2027-01': 20 },
    });
  });

  test.each(['usd', null, { code: 'gbp' }])(
    'never combines local sterling receipts with unconfirmed units (%j)',
    currency => {
      const result = view(
        [invoice(100, '2026-12-20T00:00:00Z'), invoice(25, '2027-01-03T00:00:00Z', currency)],
        [
          { id: 'confirmed-row', status: 'succeeded', amount: 10, currency: 'gbp' },
          { id: 'other-row', status: 'pending', amount: 0, currency: 'usd' },
        ]
      );
      expect(result.summary).toMatchObject({
        revenueBasis: {
          source: 'local_ledger',
          calendarMonthUtc: '2027-01',
          currency: null,
          status: 'currency_unconfirmed',
        },
        totalRevenue: null,
        monthRevenue: null,
        refundedTotal: null,
        undatedRefundTotal: null,
        revenueByMonth: {},
        totalTransactions: 2,
        activeSubscriptions: 1,
      });
      expect(result.items.find(row => row.id === 'confirmed-row')).toMatchObject({
        amount: 10,
        currency: 'gbp',
        amountCurrency: 'gbp',
      });
    }
  );

  test('a covered payment with contradictory units withholds aggregates and never claims an inferred amount currency', () => {
    const result = view(
      [{ ...invoice(25, '2027-01-03T00:00:00Z'), stripePaymentIntentId: 'fixture-covered' }],
      [
        {
          id: 'covered',
          stripePaymentId: 'fixture-covered',
          status: 'succeeded',
          amount: 0,
          currency: 'usd',
        },
      ]
    );
    expect(result.summary.totalRevenue).toBeNull();
    expect(result.items[0]).toMatchObject({ amount: 25, currency: 'usd', amountCurrency: null });
  });
});

describe('independent recorded receipt evidence', () => {
  const view = (invoices, payments = []) =>
    buildPaymentsView({
      invoices,
      payments,
      users: [],
      subscriptions: [{ status: 'active' }],
      now: new Date('2027-01-15T00:00:00Z'),
    });

  test('an invoice creation date cannot establish its cash receipt month; valid dates remain in dated series', () => {
    const result = view([
      { status: 'paid', currency: 'gbp', amount: 100, createdAt: '2027-01-01T00:00:00Z' },
      { status: 'paid', currency: 'gbp', amount: 25, paidAt: '2027-01-02T01:00:00+01:00' },
      { status: 'paid', currency: 'gbp', amount: 20, paidAt: '2027-02-30T00:00:00Z' },
      { status: 'paid', currency: 'gbp', amount: 15, paidAt: '2027-01-20T00:00:00Z' },
    ]);
    expect(result.summary).toMatchObject({
      totalRevenue: 160,
      monthRevenue: 25,
      undatedIncomeTotal: 135,
      revenueByMonth: { '2027-01': 25 },
      activeSubscriptions: 1,
    });
  });

  test.each(['not-an-amount', null, false, -1, {}])(
    'invalid actual paid amount %j cannot become confirmed zero',
    amount => {
      const result = view([
        { status: 'paid', currency: 'usd', amount, paidAt: '2027-01-02T00:00:00Z' },
      ]);
      expect(result.summary).toMatchObject({
        revenueBasis: { currency: null, status: 'amount_unconfirmed' },
        totalRevenue: null,
        monthRevenue: null,
        undatedIncomeTotal: null,
      });
    }
  );

  test('invalid explicit paidAmount cannot fall back to sticker amount; partial refunds without amount are unresolved', () => {
    expect(
      view([{ status: 'paid', amount: 100, paidAmount: 'unknown', currency: 'gbp' }]).summary
        .totalRevenue
    ).toBeNull();
    expect(
      view([], [{ status: 'partially_refunded', amount: 10, currency: 'gbp' }]).summary.totalRevenue
    ).toBeNull();
  });

  test('exact independently denominated invoice rows survive unrelated mixed currencies; padded own units normalize', () => {
    const result = view(
      [
        { status: 'paid', currency: ' GBP ', amount: 25, stripePaymentIntentId: 'pi_gbp' },
        { status: 'paid', currency: 'usd', amount: 15, stripePaymentIntentId: 'pi_usd' },
      ],
      [
        { id: 'linked-gbp', status: 'succeeded', amount: 0, stripePaymentId: 'pi_gbp' },
        {
          id: 'linked-usd',
          status: 'succeeded',
          amount: 0,
          stripePaymentId: 'pi_usd',
          currency: 'USD',
        },
        { id: 'own', status: 'succeeded', amount: 5, currency: ' GBP ' },
      ]
    );
    expect(result.summary.totalRevenue).toBeNull();
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'linked-gbp', amount: 25, amountCurrency: 'gbp' }),
        expect.objectContaining({ id: 'linked-usd', amount: 15, amountCurrency: 'usd' }),
        expect.objectContaining({ id: 'own', amount: 5, amountCurrency: 'gbp' }),
      ])
    );
  });

  test('mixed currencies behind the same exact allocation cannot label an invoice-derived row', () => {
    const result = view(
      [
        { status: 'paid', currency: 'gbp', amount: 25, stripePaymentIntentId: 'pi_mixed' },
        { status: 'paid', currency: 'usd', amount: 15, stripePaymentIntentId: 'pi_mixed' },
      ],
      [{ id: 'linked', status: 'succeeded', amount: 0, stripePaymentId: 'pi_mixed' }]
    );
    expect(result.items[0].amountCurrency).toBeNull();
    expect(result.summary.totalRevenue).toBeNull();
  });
});

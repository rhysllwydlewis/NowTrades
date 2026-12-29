# Stripe subscription webhook integrity (private staging only)

This design does not enable live payments, make provider requests during tests, or migrate existing billing data. Keep production and billing flags unchanged until the launch checks below are complete.

## Authoritative sequence

1. Canonical and legacy routes retain Stripe signature verification and pass their actual configured Stripe client to the same handler. Unknown event types are ignored; a known payment/entitlement event cannot run without a complete event identity and current provider client.
2. A durable event identity is claimed in the authoritative PostgreSQL adapter. A customer-specific resource claim prevents simultaneous or reordered provider reads from committing out of sequence. Both claims are fenced by unique tokens and leases; a stale worker cannot overwrite a newer worker.
3. Retrieve current Stripe objects outside the database transaction, not the stale delivery snapshot. Verify that IDs, customer metadata's NowTrades account, session `client_reference_id`, checkout metadata, subscription, invoice and any local records agree. Reject conflicting account references. For Stripe API Clover, use `invoice.parent.subscription_details.subscription`, subscription item period fields, invoice `payments`, and the exact Checkout `invoice` link (subscription Checkout has no direct PaymentIntent by design). Fully paginate invoice payments when necessary.
4. A local paid tier needs all of: a single fixed GBP provider price matching the canonical configured plan/interval (or an already verified historical price/durable checkout intent); current provider status **active** with a paid required latest invoice and future actual period, or a provider-confirmed **trialing** status with a future trial end. An incomplete, unpaid, failed, paused, expired, unrecognized-price, missing-period or unverifiable subscription does not activate. A completed unpaid Checkout cannot independently activate. Zero-payment valid trials do not create paid partner bonuses. Unknown observed prices never become verified historical prices merely by a replay.
5. Atomically update the exact checkout/payment/invoice and provider subscription, recompute the account's strongest currently live entitlement across records, and synchronize the owner and their own supplier profiles. The event is marked processed in the same fenced transaction. No local JSON fallback is allowed for billing event processing.
6. Paid-to-paid scheduled downgrades take effect only when the real provider price changes. A deleted provider subscription ends its entitlement; it cannot create indefinite unpaid lower-tier access. Another genuinely live account subscription or explicitly authorized local entitlement record can still govern.
7. Refunds use the current verified charge and exact payment/invoice associations, distinguish partial from full refunds, and are not overwritten by late payment-intent messages. A renewal refund can be recorded even before the invoice event if the provider proves the exact invoice-payment link. Refund accounting does not silently cancel a subscription: the provider's current subscription status determines its entitlement. The admin ledger counts actual paid invoice amounts once rather than counting a Checkout session as a second cash receipt.
8. Billing history is idempotent by invoice identity. Eligible partner-credit and service/gallery-limit effects are durably recorded in the processed event and retried idempotently if their post-commit work fails. Billing email notifications are best effort after successful commit, not financial authority. Failure notices use the provider's next retry date or “Not scheduled”; cancellation notices reflect ended access, not future entitlement. Delayed reminder events do not mutate account state.

The existing active-contract upgrade policy remains unchanged: provider-confirmed price changes use the existing prorations policy, which may bill adjustments on a subsequent invoice. This does not authorize a new unverified subscription or a second independent checkout.

## Required launch gates

- Preserve the checkout-intent migration/reconciliation gate in `docs/SUBSCRIPTION_CHECKOUT_INTENTS.md`. Reconcile any previously created open/completed sessions and customer associations before enabling a commercial environment.
- Audit legacy subscriptions and payments against current authoritative Stripe data using a separately reviewed, explicit migration. In particular, identify historical paid rows whose Stripe ID/period was cleared by the former deletion/downgrade path, separate genuinely authorized manual grants from accidental unbacked paid records, and review duplicate customer/invoice/payment references, grandfathered price IDs, and the historic processed-event ledger. Do not infer manual authority from a user's stale `isPro` flag. Do not erase historical processed-event rows or indiscriminately replay real provider events. The new handler deliberately honors historic processed event IDs; deploying it alone does not retroactively repair bad records.
- Review all required event types on the actual Stripe webhook endpoint under a permitted isolated test account; current code supports asynchronous Checkout success/failure/expiration, invoice creation/paid/payment failure/payment success/void/uncollectible, subscription create/update/delete/pause/resume/pending-update transitions, current payment intents and refunds, and reminder events. Do not enable live mode to perform tests.
- Confirm provider event delivery and authoritative DB transaction/claims integration, environment keys/price table and explicit customer identity association. Check unresolved webhook retry rows and pending durable effects after test delivery. Verify refund and payout accounting against provider reports (no independent marketplace/Exchange money authority is introduced here).
- No production activation, real customer data, emails, Stripe charges or provider account changes are authorized by this development work.

## Tests

Run the synthetic scenario in Node 22 or Jest:

```
node tests/helpers/stripe-webhook-reconciliation-scenario.cjs
npx jest --runInBand --coverage=false tests/unit/stripe-webhook-reconciliation.test.js tests/unit/stripeWebhookHandler.test.js tests/unit/stripe-webhook-no-record.test.js tests/integration/subscription-entitlements.test.js tests/unit/admin-payments-view.test.js
```

Run the real adapter acceptance only inside the existing explicitly disposable loopback PostgreSQL CI configuration (`CI=true`, `NODE_ENV=test`, `E2E_MODE=full`, `NOWTRADES_LOCAL_ACCEPTANCE=true`, database name `nowtrades_e2e`):

```
node --test scripts/neon-adapter/stripe-webhook-acceptance.test.cjs
```

The provider is synthetic, not a real Stripe client. The test creates unique falsified account/contract/event records and removes only those records. It verifies transactional rollback, retry, failure/recovery, provider price-phase changes, logical duplicate invoice events, durable effect completion and stale-worker fencing. It replaces the obsolete real-Mongo Stripe lifecycle test now that the repository uses PostgreSQL.

## Provider references

- [Stripe subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks)
- [Stripe webhook event ordering](https://docs.stripe.com/webhooks#event-ordering)
- [Checkout fulfilment and asynchronous payment status](https://docs.stripe.com/checkout/fulfillment)
- [Checkout Session object (Clover)](https://docs.stripe.com/api/checkout/sessions/object?api-version=2025-12-15.clover)
- [Invoice object (Clover)](https://docs.stripe.com/api/invoices/object?api-version=2025-12-15.clover)
- [Invoice Payment object (Clover)](https://docs.stripe.com/api/invoice-payment/object?api-version=2025-12-15.clover)

### Old dashboard checkout with no client reference

The retired dashboard-only billing button created a session without a client reference, billing interval or subscription-owner metadata. The application must not adopt that session, grant access from its return URL, or create another paid session to work around it. Both later hosted checkout routes did include those references.

Read-only support triage: identify the original provider customer, session, contract and invoice in the provider dashboard; compare them with the authenticated NowTrades account, configured GBP price and actual billing period. Check users, subscriptions and payment history for duplicate customer bindings. If ownership or settlement is ambiguous, keep the new checkout blocked and refer it to the billing operator. Do not guess from a matching email, fabricate metadata or mark an invoice paid. Where a separately authorised operator has resolved the association and current provider contract data can verify it, normal signed contract/invoice delivery can synchronise access. The original unbound Checkout event remains untrusted.

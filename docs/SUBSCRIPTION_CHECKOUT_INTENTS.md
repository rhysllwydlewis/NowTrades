# Durable subscription checkout intents

An authenticated NowTrades account may have one unresolved hosted subscription checkout at a time. The intent does not grant a plan or move money; the customer must complete hosted payment, and signed Stripe events and verified subscription state govern entitlement.

## API

- `GET /api/v2/subscriptions/checkout-intent`: returns only the caller's pending intent state, opaque attempt identifier, plan and billing interval (or null). No Stripe customer ID, session ID, URL or provider configuration is exposed.
- `POST /api/v2/subscriptions/create-checkout-session` and legacy `POST /api/payments/create-checkout-session`: resolve prices on the server and use the same intent coordinator. The same valid selection can resume; another selection is refused while an earlier checkout is unresolved.
- `POST /api/v2/subscriptions/checkout-intent/cancel`: authenticated, CSRF-protected and write-limited; body `{attemptId}` must match the account's exact pending intent. It may expire an open hosted checkout, but never cancels a completed subscription.
- Legacy direct subscription creation responds `CHECKOUT_REQUIRED` with the hosted checkout endpoint. No application client should perform an independent direct charge.

## State and recovery

The PostgreSQL-backed collection `subscription_checkout_intents` has one deterministic account slot. Atomic insert-if-absent and compare-and-set version/attempt checks prevent competing operations. Local fallback storage is not authoritative for billing.

| State | Behaviour |
| --- | --- |
| reserved | No hosted session has been submitted. A user may explicitly cancel this reservation; a stale worker cannot later publish it. |
| creating | Exact provider request, UUID idempotency key and expiry are persisted before the call. A same-selection retry uses those values. Provider absence or transport failure is not a cancellation. |
| open | Retrieve the verified provider session before resuming. A different price, plan or interval needs explicit cancellation, or a verified provider-terminal session. |
| cancelling | A durable marker fences earlier create/resume requests. Expiration is performed only for a verified open session; a failed verification keeps the account blocked. |
| completed | Prevent another checkout while the linked subscription is live, incomplete or awaiting a webhook. A verified ended provider contract may allow a fresh intent after local contract reconciliation. |
| closed | The preceding attempt is proven terminal or explicitly cancelled before submission. A new deliberate checkout request may reserve a new UUID. |

The provider is re-read because an idempotent Stripe response is a saved original response, not necessarily today's session status. Stripe idempotency retention is not a permanent account lock; no new request is invented just because the key is old. Unknown outcomes require explicit reconciliation or support. No timeout deletes an unresolved account slot.

Before creating a session, the coordinator checks all verified known provider customers for legacy open sessions and nonterminal contracts. One owned legacy open session may be adopted rather than duplicated. A completed legacy session without a verified ended subscription, multiple sessions, ambiguous ownership, truncated provider results, or a failed authoritative store read blocks another checkout. A payment reference is written idempotently for the actual session before its URL is returned.

## Release and operations

- This feature is not authority to enable payments, create live sessions or change an account's billing. All automated tests use synthetic provider responses and, for persistence acceptance, an explicitly isolated loopback PostgreSQL test database.
- Before any separately approved live rollout, reconcile provider customer metadata and old independent checkouts/contracts against the application's account records. The pre-rollout code did not durably record every failed checkout creation, so an orphan provider customer/session that has no local account link cannot be safely discovered by this application alone. Review such records and disable independently created legacy payment paths. Do not run real-charge tests.
- If an unknown outcome remains blocked, inspect the authoritative provider account and local intent under the existing support/billing process. Never delete the intent or rotate its key merely to make checkout work.
- Verify provider price IDs, billing intervals, tax and any configured eligible trial before enabling live payment. A return URL is not a payment receipt.

Primary Stripe documentation: [Checkout Session creation](https://docs.stripe.com/api/checkout/sessions/create), [session expiration](https://docs.stripe.com/api/checkout/sessions/expire), [idempotent requests](https://docs.stripe.com/api/idempotent_requests), and [session list](https://docs.stripe.com/api/checkout/sessions/list).

The old `POST /api/v1/billing/checkout` dashboard alias now returns the same-origin plan-management URL. It neither selects a monthly plan on the user's behalf nor creates a separate provider session.

### Old dashboard checkout with no client reference

The retired dashboard-only billing button created a session without a client reference, billing interval or subscription-owner metadata. The application must not adopt that session, grant access from its return URL, or create another paid session to work around it. Both later hosted checkout routes did include those references.

Read-only support triage: identify the original provider customer, session, contract and invoice in the provider dashboard; compare them with the authenticated NowTrades account, configured GBP price and actual billing period. Check users, subscriptions and payment history for duplicate customer bindings. If ownership or settlement is ambiguous, keep the new checkout blocked and refer it to the billing operator. Do not guess from a matching email, fabricate metadata or mark an invoice paid. Where a separately authorised operator has resolved the association and current provider contract data can verify it, normal signed contract/invoice delivery can synchronise access. The original unbound Checkout event remains untrusted.

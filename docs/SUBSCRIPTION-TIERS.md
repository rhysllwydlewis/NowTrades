# NowTrades trade subscription tiers

The supplier subscription is separate from any Exchange transaction or commission. Starter is free; Professional and Professional Plus are paid. Review the [current prices and service limits](STRIPE_SUBSCRIPTION_GUIDE.md#current-pricing-structure), using [the billing registry](../config/billingPlans.js) for display prices and [the entitlement model](../models/Subscription.js) for feature limits. Do not quote a legacy EventFlow price, guaranteed free trial, lead count or payback period.

| Plan | Active services | Portfolio photos | Areas served |
| --- | ---: | ---: | ---: |
| Starter | 3 | 10 | 3 |
| Professional | 50 | 500 | 5 |
| Professional Plus | Unlimited | Unlimited | 10 |

The yearly amount is an annual charge, not a monthly direct debit. Any first-time trial depends on server configuration and account history. Stripe's hosted checkout confirms the amount, interval, promotion, tax and trial, if offered, before the customer accepts. A preview with billing unavailable does not collect payment.

## Changes and access

- Select a new paid plan on the trade account page at `/supplier/subscription`. A return URL or a successful checkout request on its own is not proof of a paid entitlement.
- An existing paid upgrade takes effect after the provider confirms the price change. The prorated adjustment may be collected on a later invoice.
- A paid-to-paid downgrade is scheduled at the period boundary and applies when the provider's price changes. A cancelled provider contract does not create indefinite paid access.
- The server checks the current subscription before granting a paid feature. Provider-backed paid access requires a confirmed active term or eligible active trial; failed payments use the billing portal for recovery. Do not advertise event bookings, payments between trades and customers, or Exchange settlement as a plan feature.

See [checkout intent recovery](SUBSCRIPTION_CHECKOUT_INTENTS.md), [event reconciliation](STRIPE_WEBHOOK_RECONCILIATION.md) and the [implementation guide](features/SUBSCRIPTION_SYSTEM.md).

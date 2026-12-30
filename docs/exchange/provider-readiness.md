# Exchange provider and registry readiness (29 December 2026)

The current Exchange is a synthetic preview. Nothing below authorises a payment,
registry operation, or live provider connection. This is the implementation
contract to take to a prospective escrow provider and compliance reviewer.

## Verified scheme boundary

The [Environment Agency scheme guidance](https://www.gov.uk/guidance/clean-heat-market-mechanism-fossil-fuel-boiler-sales-targets-and-credits)
confirms that registered credit holders may sell their surplus and only obligated
scheme participants may receive credits by transfer. Eligible standalone heat
pumps generate one credit; qualifying hybrid units generate half a credit. The
parties agree the contract and payment outside M-CHMM, then complete the official
transfer in M-CHMM. The government does not intermediate the payment.

Use the actual registry year and eligibility, not a marketplace listing or an
uploaded certificate screenshot, as the source of transferability. The published
transfer period for the 2026 scheme year is 1 October 2026–30 September 2027;
apply the relevant vintage, carry-over and expiry rules from verified registry
records. The platform is not a buyer or owner of credits. Only disclose the
registered counterparty identities for the agreed contract and transfer. See
[scheme registration](https://www.gov.uk/guidance/clean-heat-market-mechanism-report-online-get-credits)
and [regulation 24](https://www.legislation.gov.uk/uksi/2025/81/regulation/24/made).

## Transpact: candidate, not contracted provider

The [published partner API](https://www.transpact.com/Partner-Opportunities.aspx)
describes partner-created conditional payments and optional fee deductions at
payout. Do not use commission fields that pay the platform when funding begins.
They would violate the agreed success-only business model. A possible mapping for
one all-or-nothing settlement is a fixed recipient-payout deduction representing
both parties' independently rounded success fees; it needs written provider
approval and sandbox proof before implementation.

Illustrative before-tax quote for one £300 credit:

| Item                                                 |     GBP |
| ---------------------------------------------------- | ------: |
| Credit consideration                                 | £300.00 |
| Buyer fee (2.5%)                                     |   £7.50 |
| Seller fee (2.5%)                                    |   £7.50 |
| Held for consideration and buyer fee                 | £307.50 |
| Candidate combined deduction on full seller release  |  £15.00 |
| Seller net payout                                    | £292.50 |
| Illustrative separate buyer-paid standard escrow fee |   £5.98 |
| Illustrative total buyer funding                     | £313.48 |

The [published price schedule](https://www.transpact.com/Prices.aspx) has a
standard combined £5.98 charge below £10,000 and higher fixed charges for larger
payments; non-standard cases, disputes, currency/country restrictions, interest,
large-payment charges and taxes need separate confirmation. Do not model every
volume at £5.98 or assume a quoted price is guaranteed. The exact provider fee,
fee calculation base and charge allocation must be returned by the validated
provider before the parties accept an order. NowTrades' own quote uses integer
half-credits and pence, with separate buyer/seller rounding; the current quote is
explicitly sandbox-only and taxes unconfirmed.

A fixed recipient-payout commission may apply pro rata to a partial payment.
Therefore do not implement it until the provider can enforce the approved
all-or-nothing release conditions (including refund and dispute handling) or an
equivalent verified mechanism. A cancellation/refund must not create marketplace
commission; unavoidable escrow charges must be disclosed and reconciled separately.
Transpact's [partner terms](https://www.transpact.com/Service-Terms-3rdParty.aspx)
state that provider acceptance is discretionary, and platform commission receipts
are paid in batches, not necessarily immediately. Reconcile earned commission
separately from cash remitted and any provider surcharge.

### Batch remittance acceptance test

Ask for a sanitised remittance statement and its matching bank entry. The
provider's [partner terms](https://www.transpact.com/Service-Terms-3rdParty.aspx)
provide for bulk commission payments, potentially net of surcharges. A single
bank reference does not identify the fee for a particular deal.

Use two completed £300 test trades: each earns £15 commission. Require the
provider to identify both £15 lines by stable transaction or allocation IDs,
reconcile the £30 gross total against any separately itemised deductions and the
net cash paid, and show refunds, reversals or missing lines explicitly. Replaying
the statement must not credit either deal twice. An unitemised £30 deposit, a
£14.99 net receipt asserted to be the £15 fee, or a provider charge that differs
from the agreed quote must leave reconciliation open. Do not undo a confirmed
seller payout or make transferred credits available again. A batch reference
must never be repurposed as a per-deal remittance ID. This is an acceptance
requirement, not support for importing real statements.

## Required evidence and security requirements

1. Written confirmation of CHMM eligibility, accepted transaction nature,
   permitted contractual conditions, fees/taxes and high-value limits, and whether
   both success fees can be held and deducted only on complete settlement. Confirm
   refund, dispute, partial release and failed-settlement behavior explicitly.
2. Approved partner test access and actual provider API authentication, test-only
   email addresses controlled by the project, separate credentials/environments,
   explicit test flag, secret rotation and scoped access. No test creation calls
   to real counterparties or live-money endpoints.
3. Dedicated provider transaction reference bound to the immutable order/version,
   exact payer/payee, GBP and penny amount. Duplicate requests and uncertain
   creation responses must reconcile before retrying; never create duplicate holds.
4. The public callback documentation describes event notification fields, but does
   not establish cryptographic signing or replay protection. Treat notifications
   as hints to fetch authenticated status/history from the provider. Do not mark
   funds protected or settled from callback contents alone. Establish official
   signing/verification, independent reconciliation, and duplicate/out-of-order
   handling with the provider. Full and partial payment events must be distinct.
5. Obtain the Environment Agency's approved registry verification procedure. No
   credential sharing, registry scraping, unapproved machine transfer, or claim
   that the marketplace owns or controls credits. Require independently verified
   matching transfer identifiers, quantity, vintage and both parties before release.
6. Regulatory and data-protection review: authorised business identity, payment
   services perimeter, AML/KYC responsibilities, secure retention, data notices and
   incident/dispute escalation. A provider's authorisation does not authorise the
   marketplace. Review the [FCA payment-services guidance](https://www.fca.org.uk/firms/consider-if-you-provide-payment-services).
7. Acceptance on approved provider and registry test systems: amount/tax/fee
   reconciliation, unavailable provider/registry, duplicate callback, wrong
   account, wrong year/quantity, stale revision, refund before transfer, dispute,
   partial payout, and payout after refusal or conflicting evidence. All fail closed.

No real participant registration, payments or transfer actions until these gates
are evidenced independently. The public information page and synthetic preview
remain distinct from a live trading service.

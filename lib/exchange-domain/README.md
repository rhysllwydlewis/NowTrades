# NowTrades Exchange: sandbox domain contract

No network, database, live provider API, bank details, checkout or registry credentials are used here. Commercial examples are not market prices. The isolated host must present these records as **synthetic**: neither a verification reference, contract hash nor a button is evidence of a real-world transfer.

## Integration

- CommonJS: `createState()`, `quote({quantityHalfUnits,unitPricePence,escrowFeePence})`, `applyCommand(state,actor,command,{now?})`, `projectState(state,actor,{now?})`, `SCHEME_RULE`, and `DomainError`. Times are UTC ISO strings or epoch milliseconds. Never trust a browser clock.
- `applyCommand` returns `{state,result:{id,status,...}}`. It does not mutate its input on failure or success. Commit **the entire returned state and any service records in one durable compare-and-swap transaction**; re-evaluate commands against the latest data on a CAS conflict. The reducer does not persist anything. It uses random entity IDs and a server clock by default.
- Commands are flat. Optional `expectedRevision` is a trusted **store** revision, not the member workspace counter. Use `idempotencyKey` on commands, required on provider events. A reused event key with different fields fails. Use a stable unique server-side principal ID per simulated provider. Real authenticated provider events are not implemented.
- The adapter must verify Exchange membership and organisation, role, specific staff scopes, MFA, signatory delegation, evidence permissions and any applicable operational holds on every request. Actor fields are trusted server claims, not user-editable input. Member `readOnly:true` and `canSign:true` have separate effects. Ordinary consumer accounts and general NowTrades administrators are not eligible by default.
- Only the server may apply a provider-source event. **Never expose provider events or a payout button via a browser endpoint.** A password, browser receipt, self-reported payout or screenshot cannot release mock or real money.
- A member’s workspace contains their own organisation, own requests and bilateral deals; never return or serialise the raw state. Counterparty registry identities appear only after both introduction consents. A suspended or expired member can refer an open deal number/status to support, but not inspect its financial details or advance it. Admin read scopes are explicit. Finance-only staff receive a deidentified ledger in `financeTransactions`. Send private responses with no-store.
- Optional member permission enforcement narrower than `member` (e.g. owner vs originator vs finance) and step-up requirements are the adapter’s responsibility. Generic `admin` without scopes is denied. The outward `actions` array describes domain permissions; the UI must also honour narrower service roles.
- `DomainError` has `code`, `status`, `message`. Interpret 403/404/409/422 without exposing internals.

## Fees and eligibility

`quantityHalfUnits=1` is 0.5 credit; `unitPricePence=30000` is £300 **per full credit**. Multiply then round positive halves upward to one penny; calculate and round each side’s 2.5% from that gross independently. All ledger numbers are safe integers; intermediate arithmetic is BigInt. Buyer funds gross + buyer fee + disclosed external escrow fee. Seller net is gross less seller fee. Commission received is **zero** until the two separate receipt legs are reconciled. VAT and unknown exceptional provider charges are excluded, *not* certified as zero. Fee estimates and rules are versioned. No negotiated volume discount is on by default.

Only the plan's 2026/27 vintage is enabled: 1 October 2026 to 30 September 2027 inclusive in Europe/London, stopping new business from 17 September 2027 before the statutory cut-off. Internal sandbox policy uses a 90-day organisation check, 24-hour inventory check, up-to-24-hour reservation/quote and one-hour pre-transfer recheck. These are conservative product assumptions, not statutory extensions or provider commitments. No carried-over or future vintage is implicitly eligible.

## Application, orders and deal lifecycle

All references below are **opaque restricted record IDs**, not raw files, personal data, external links or bank details. Any real provider/evidence capture requires an approved independent method and role-gated storage outside this module.

| Command | Required fields beyond type | Who / effect |
| --- | --- | --- |
| APPLY_ORG | legalName, registryId, eligibility: participant or certificateHolder | Applicant. Adapter assigns actor.orgId itself. Pending, never automatically admitted. |
| VERIFY_ORG | orgId, approved:boolean, reference | Unaffiliated verify staff. Adapter requires separate initial evidence review/countersignature. Rejection/suspension freezes open deals. |
| VERIFY_HOLDING | orgId, schemeYear, quantityHalfUnits, reference | Unaffiliated verify staff; authoritative current available balance, not a wallet. A reduced balance below commitments freezes exposed deals. |
| CREATE_ORDER | side: buy/sell, schemeYear, quantityHalfUnits, unitPricePence; optional minLotHalfUnits, expiresAt | Verified organisational member. Buyers must be participants; sellers may also be eligible certificate holders. Buyer can omit limit; seller must specify price. |
| EDIT_ORDER | orderId, schemeYear, quantityHalfUnits, unitPricePence; optional minLotHalfUnits, expiresAt | Own, open, unreserved and unfilled request. To change vintage create a new one. |
| WITHDRAW_ORDER | orderId | Own, open, unreserved request only. |
| MATCH | buyOrderId, sellOrderId, quantityHalfUnits, unitPricePence, escrowFeePence | Unaffiliated matching staff. Compatible year, quantities and initial price; reserves both sides in the same transaction. |
| COUNTER | dealId, termsVersion, unitPricePence | Either matched organisation. New immutable version/hash, resets provisional consents. |
| ACCEPT_TERMS, CONSENT_INTRO | dealId, termsVersion | Each matched organisation separately approves each stage. No counterparty identity after a single consent. |
| SIGN_CONTRACT | dealId, termsVersion, contractHash | Authorised director/delegate separate from that side’s order creator and offer negotiators. Hash must match displayed contract. Two signatures. Sandbox acknowledgement is not a legal contract. |
| ACCEPT_QUOTE | dealId, termsVersion | Both authorised signatories reconfirm locked terms. New price requires new terms, never edited funds due. |
| OPEN_ESCROW | dealId, termsVersion | Unaffiliated escrow staff; creates only a sandbox proposal reference; no protected money implied. |
| RECHECK_HOLDING | dealId, reference, quantityHalfUnits | Verify staff, **after** exact protected funding. Quantity is fresh total available balance, not just deal size. |
| SUBMIT_EVIDENCE | dealId, registryReference, quantityHalfUnits, schemeYear, sellerRegistryId, buyerRegistryId, evidenceRef | Each party independently. Distinct restricted records; any discrepancy freezes the case. After deadline, reject: no grace period. |
| REVIEW_TRANSFER | dealId, reference | Two distinct unaffiliated review officers independently check both submissions against distinct official verification records. No trust in a single party or screenshot. |
| DISPUTE | dealId, reason | A party or independent review staff requests hold; no funds released. |
| CANCEL | dealId, reason | Party/independent review staff before a binding agreement; atomically releases internal requests, no fee. |
| EXPIRE | dealId | Matching staff/controlled scheduler; expires only lapsed, uncontracted offers, including independently reviewed held offers that have never reached escrow. A signed or funded case cannot be silently released. |
| REQUEST_REFUND | dealId, reason | Review staff can record a refund review only before a transfer might have begun. Independent provider report is still required. Partial/unknown delivery is held for external resolution. |
| ARCHIVE | dealId | Review staff; only after full reconciled settlement. |

Provider event fields for every row below: `dealId,providerRef,mode:'sandbox',idempotencyKey`. Test-source actor is `{role:'provider',id:'<stable sandbox source>'}`. Simulate a timeline with these events only from a **local test/drill**, not from user assertions.

| Event | Additional data and prerequisites |
| --- | --- |
| PROVIDER_ACCEPTED / PROVIDER_DECLINED | First independent proposal outcome. A decline before funding frees reservation; no fee. |
| PROVIDER_FUNDED | currency:'GBP', amountPence (exact buyer total), cleared:true, protected:true, payerRegistryId (matched buyer). Any mismatch holds; not an official transfer. |
| PROVIDER_RELEASE_PENDING | releaseAuthority:'BOTH_PARTIES' or 'INDEPENDENT_REFEREE'; only after both official evidence reviews resulted in full confirmed transfer. A subsequent simple dispute may be resolved solely by the simulated provider with an independent-referee authority; compliance and reconciliation holds cannot be bypassed. |
| PROVIDER_SELLER_PAID | currency:'GBP', sellerPaidPence, sellerRegistryId (matched seller). Exact seller net required; platform still has no recognised receipt. |
| PROVIDER_SETTLED | currency:'GBP', commissionReceivedPence, escrowFeePence, remittanceRef. Exact amounts and prior seller payment required. |
| PROVIDER_REFUNDED | currency:'GBP', refundedPence, providerChargePence, payerRegistryId. Only in REFUND_PENDING and prior to any possible transfer; no success fee. Unexpected charges or payout recipients go to reconciliation. |

## Operational boundaries

Internal reservations do **not** lock the official registry. Unknown payment events, partial/mismatched evidence, source outages and contested irreversible transfers require independent review under agreed terms. There is deliberately no “release anyway”, delete-ledger, fabricated periodic clearing, unsigned callback, or reverse-registry action. Service/operational support cases may record a referee referral; a human decision alone never sets a deal to settled. Counteroffers and acceptances preserve participation history to prevent self-approval and affiliated review. Existing compliance or reconciliation holds cannot be replaced with lower-severity simple disputes. Support may not resolve a real dispute with these sandbox commands.

Only synthetic references are supported. No live fund custody, registry integration, verified provider quote, tax invoice, legal contract, authentic registry evidence, independent reconciliation feed, bank account, title transfer or production activation is implied. New vintages, currency, VAT/invoices, commercial terms, provider/API controls, operating deadlines and approved official proof must be vetted before any distinct live system is considered.

Run locally, no external credentials required:

    node --test tests/exchange-domain/*.test.js tests/unit/exchange-security-boundaries.test.js

The application-controls suite independently exercises the service extras over fresh store instances with serialised mock CAS persistence, including private drafts/discard, selected-only submission evidence visibility, invite withdrawal and original-deadline expiry, and four per-account notification opt-ins. Those controls intentionally do not activate domain eligibility or contact anyone.

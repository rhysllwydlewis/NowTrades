# NowTrades Exchange: independent acceptance register

**Baseline:** private product plan v1.0, 27 December 2026, sections 4–13; approved clean 80-view render set. The filenames and numbers below refer to that set, not to a public/live website. In this register a specification, an automated assertion, a screenshot and a working external integration are four different things.

**Acceptance boundary:** sandbox with synthetic organisations, local files and no real funds, bank details or registry transactions. The public marketplace, third-party provider and registry have not granted a production trading approval by virtue of this test. Test data must never appear as live inventory.

## Journeys, screens and pass conditions

Each ID must be reachable from a legitimate starting state, not just a hand-edited URL. For conditional UI, start with the relevant authorised test actor and durable deal state. Check the resulting state after a reload, equivalent direct API denial for restricted actions, and both counterparties' views. The heading alone is not a pass.

| ID  | Screen/interaction       | Independent acceptance oracle                                                                                             |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 01  | Exchange landing         | Anonymous user sees purpose and working apply/sign-in destinations, never a list of real orders.                          |
| 02  | How it works and fees    | Example identifies each side’s 2.5%, separates escrow, and says when commission is earned; calculator reconciles.         |
| 03  | Sign in                  | Uses normal NowTrades authentication and a safe return URL; applicant is not admitted by signing in alone.                |
| 04  | Organisation application | Valid fields persist; normal consumer cannot self-authorise or self-verify.                                               |
| 05  | Eligibility evidence     | Allowed file, type, size, access restriction and upload failure handled; never ask for registry credentials.              |
| 06  | Review application       | Displayed data equals input; Back retains edits; deliberate submission only once.                                         |
| 07  | Verification pending     | Pending applicant can track own application; no trading actions or private inventory.                                     |
| 08  | MFA                      | Existing identity provider verifies second factor; wrong/expired/cancelled verification cannot authorise elevated action. |
| 09  | Workspace                | Server-scoped counts and working navigation, including zero data; unverified users denied.                                |
| 10  | Private matches          | Compare clean reference 10 at 1440 × 975; scoped rows only, deadline/units correct; no AI filler or public price feed.    |
| 11  | Create buying request    | Half/full quantities allowed; reject zero, quarter, invalid year/amount. Reload persisted record.                         |
| 12  | Requests                 | Only owned orders; status, filters and details remain consistent after mutation.                                          |
| 13  | Create selling offer     | Must be eligible and supported by current holdings; insufficient units rejected.                                          |
| 14  | Offer management         | Correct available/reserved units and revisions; stale changes rejected.                                                   |
| 15  | Seller-side matches      | Own candidate matches only; counterparties anonymised before joint consent.                                               |
| 16  | Offer detail             | Server-projected terms; no unauthorised identity or data from another deal.                                               |
| 17  | Counteroffer dialog      | Validate terms; update version; old offer and stale acceptance cannot supersede. Escape restores focus.                   |
| 18  | Introduction consent     | Explicit consent by each party; one alone never reveals real names.                                                       |
| 19  | Identity disclosure      | Only the consenting deal parties can see necessary legal identity, after both consents.                                   |
| 20  | Contract and signing     | Versioned terms; both authorised signatories with step-up; one signature is not a contract completion.                    |
| 21  | Quote and fees           | All-in buyer total, seller net, each fee, external cost, expiry. Reprice requires new approval.                           |
| 22  | Escrow handoff           | Confirm external provider and applicable fees; cancellation creates no payment; no in-app transfer.                       |
| 23  | Escrow onboarding        | Provider onboarding separately verified; simulator is not a real funded transaction.                                      |
| 24  | Awaiting funding         | No release or bank-detail editing; receipt/screenshot or client click cannot confirm clearance.                           |
| 25  | Protected funds/recheck  | Provider confirmation matches amount/currency; fresh holding check mandatory.                                             |
| 26  | Balance evidence         | Restricted, fresh, correctly scoped official evidence; wrong account/year/amount stops progress.                          |
| 27  | Official instructions    | Both parties notified, correct year and deadline; no NowTrades custody or registry password capture.                      |
| 28  | Transfer evidence        | Each party can submit bounded evidence for its own deal; unrelated tenant cannot read it.                                 |
| 29  | Awaiting verification    | One side's evidence cannot complete transfer; no unpaid commission or settlement.                                         |
| 30  | Confirmed transfer       | Provider release remains separate; staff cannot directly move money or mark it paid.                                      |
| 31  | Settlement receipt       | Only completed transfer AND confirmed provider settlement; gross, fees, payout and receipts reconcile.                    |
| 32  | Deals list               | Organisation-specific deals, status and links; none from unrelated accounts.                                              |
| 33  | Documents/invoices       | Access scoped to participant and document visibility; totals correct, not illustrative receipts.                          |
| 34  | Export pack              | Actual export with scoped contents only; cannot reveal identities before introduction or leak other evidence.             |
| 35  | Organisation profile     | Own verified details displayed; sensitive changes need review rather than instant mutation.                               |
| 36  | Team/permissions         | Members see only permitted functions; removal/revocation takes effect server-side.                                        |
| 37  | Invite team member       | Only authorised administrator can issue invitation; role limited, expiry and cancellation enforced.                       |
| 38  | Account security         | Current state/second-factor and session paths reflect real account capabilities, not simulated success.                   |
| 39  | Notification preferences | Changes persist and are user-scoped; cannot turn off mandatory security notices.                                          |
| 40  | Notification popover     | Keyboard-accessible; each item relates to a scoped event; dismiss/read is persistent.                                     |
| 41  | Help                     | Contact and escalation paths work with no payment/registry credentials requested.                                         |
| 42  | Support ticket           | New ticket saved once, owner can reopen and see it; another tenant has no access.                                         |
| 43  | Admin overview           | Normal user denied; only assigned staff permissions, scoped counts and functional work queues.                            |
| 44  | Verification queue       | Real pending items count, filters and subjects without unnecessary identity exposure.                                     |
| 45  | Verification case        | Review evidence and authority before approval; independent second reviewer required.                                      |
| 46  | Request evidence         | Specific request sent to correct case and appears in applicant's history.                                                 |
| 47  | Deal review queue        | State, reason and available actions correspond to actual deal and staff role.                                             |
| 48  | Transfer evidence review | Both notifications, version, matching amount/year; conflicts hold not settle.                                             |
| 49  | Disputes list            | Only relevant caseworkers; status/ownership displayed without unscoped downloads.                                         |
| 50  | Dispute case             | Open and apply hold; resolution recorded; cannot release funds by local override.                                         |
| 51  | Provider reconciliation  | Separate provider record, mismatch/outage condition; provider-only payout authority.                                      |
| 52  | Commission accounting    | Only earned on completed provider settlement; distinguish expected vs earned and buyer/seller portions.                   |
| 53  | Scheme rules             | Current approved rules, source and expiry; pending proposals not current law.                                             |
| 54  | Rule approval            | Maker cannot approve own draft; second authorised person can review; approved date/activation explicit.                   |
| 55  | Audit                    | Relevant append-only events, actor, time and transitions; staff cannot overwrite history or see secrets.                  |
| 56  | Staff access             | Independent approval of elevation; no self-grant or client-supplied role.                                                 |
| 57  | Validation errors        | Quarter-credit and other bad fields identified at their input; no command submitted or state changed.                     |
| 58  | No matches               | Clear, accurate zero state with valid next action; never substitute fake listings.                                        |
| 59  | Offer expired            | Offer details may remain for history; expired price cannot be accepted.                                                   |
| 60  | Insufficient credits     | Recheck blocks transfer; no success fee; operational resolution identified.                                               |
| 61  | Provider declined        | No funds/commission claimed, no instructions to transfer, correct next action.                                            |
| 62  | Cancel deal              | Confirmation and reversal/cancellation restrictions by stage; no success fee.                                             |
| 63  | Refund pending           | Pending is not completed; provider owns money and declares outcome.                                                       |
| 64  | Dispute submission       | Evidence/narrative in scope, hold recorded once; reversible dialog cancellation.                                          |
| 65  | Disputed hold            | Both sides see hold and safe support route; no release/callback can incorrectly skip hold.                                |
| 66  | Provider unavailable     | No invented status or payout; retry is safe, including after refresh.                                                     |
| 67  | Registry unavailable     | No transfer treated as verified while source unavailable; do not request credentials.                                     |
| 68  | Quote expired            | Require fresh timestamp/version and both approvals; stale quote never charged.                                            |
| 69  | Withdraw offer           | Confirmation does not remove protected existing deals or oversell reservations.                                           |
| 70  | Access restricted        | Correct explanation and remedy for unverified actor; no display of private records.                                       |
| 71  | Password reset           | Real recovery flow and generic feedback; no local password handling or enumerating accounts.                              |
| 72  | Saved offers             | Private and per user, persistent across reload; no wider access to withdrawn offers.                                      |
| 73  | Edit offer               | Edit own active offer within balance; revisions invalidate stale acceptance.                                              |
| 74  | Accept confirmation      | Shows terms and fees; provisional acceptance is not settlement or payment.                                                |
| 75  | Seller net receipt       | Gross less seller fee; buyer fees/escrow not mischarged to seller; role-specific view.                                    |
| 76  | Reservation conflict     | Stale/concurrent attempt fails; no double-reserve, correct remaining quantity.                                            |
| 77  | Funding discrepancy      | Under/overpayment or wrong currency holds with clear discrepancy; no transfer/release.                                    |
| 78  | Refund completed         | Authoritative provider result, external fee distinguished; zero platform success fee.                                     |
| 79  | Account suspended        | No new dealing; safe read/support access for existing contractual obligations as appropriate.                             |
| 80  | Support thread           | Scoped conversation, author/time/history, clear reply and persistent updates.                                             |

## Cross-cutting gates

- **Exact fee arithmetic (excluding any applicable VAT):** One credit at £300 plus £5.98 external escrow: buyer £313.48, seller £292.50, platform £15. For 1,000 at £300 plus £592.32 external escrow: buyer £308,092.32, seller £292,500, platform £15,000. Escrow is a quote from the independent provider, NOT a constant percentage or earned marketplace revenue.
- **Isolation:** signed out → denied; valid site login alone → not verified; third tenant cannot receive offer/deal/document information; two isolated organisations cannot act for one another; stale sessions and revoked roles rechecked.
- **Operations:** atomic reservations across concurrent connections, durable state after restart, immutable deduplicated settlement events, correct release of failed reservations, fee recognition once only. Test supported store with concurrent transactions, not just an in-memory mock.
- **Design/interaction:** compare live captures against each approved artboard with equivalent state and viewport. Responsive widths 320/390/768/1440, keyboard and focus restoration, dialog labels, error announcements, nav, horizontal overflow, contrast and reduced-motion behaviour. Fixture-backed screens demonstrate presentation only; they do not verify account/registry/payment integration.
- **Public safety:** unauthenticated page, ordinary NowTrades login and non-exchange site routes remain functional. No bank instructions, payment secrets, official registry credentials, manufactured live listings or contact details of counterparties before disclosure. Signed-out/admin error pages contain no data.
- **Release:** production off until independent legal/compliance sign-off, actual provider written agreement and sandbox reconciliation, authorised registry operating procedure, proven DB backup/restore and staff incident rehearsal. A green automated suite does not satisfy these controls.

## Execution evidence

Sandbox acceptance evidence below; production and exact visual equality have not been signed off.

### Independent sandbox run — 27 December 2026

- `e2e/exchange-acceptance.spec.js` ran **16 scenarios, 16 passed, zero skipped** (51.7 s on the final pass) against Chromium 147 on Linux using Node 22.24.0 and Playwright 1.65.1, a fresh real HTTP router per test, and the actual shipped HTML/CSS/JS. The local harness substitutes synthetic authenticated users and an ephemeral store. The official registry and the external money provider were **not contacted**. Provider states were injected by the separately gated local simulator, never from a member browser. UI/API scopes here should not be mistaken for production login or live financial assurance.
- Tested both independent £300 pricing examples, role/MFA/CSRF denial, bilateral identity release, stale terms/signatures, reservation conflict, four-eyes verification, unrelated-party denial, downloads, real synthetic PDF/PNG uploads, wrong file rejection, suspended participant support and no new trades. Synthetic transfer test exercised independent signatories, exact cash reconciliation, both evidence records, two staff reviewers, refusal of one-sided proof and duplicate settlement idempotency. Seller receipt showed £292.50 net; no receipt before confirmed external settlement.
- Browser journeys used genuine clicks, inputs, uploads, navigation, reload, native dialog, focus restoration and document-width checks. Tested buyer quantity validation and withdrawal, 3-step application and pending gate, 11 member workspace destinations, staff authorization plus 10 admin destinations, invitation/preference/support persistence, counteroffer modal at 320/390/768/1440 px and seller-specific settlement rendering. Reports include attachments named `private-matches-1440`, `private-matches-390` and `seller-settlement-receipt`.
- **Problems found and retested:** previously suspended organisations lost access to protected outstanding-deal support. Their limited record is now available without private terms or trading actions. The private-matches card previously lacked the minimum lot and showed raw IDs; the projection now has a short display reference and the effective minimum quantity. No made-up public market data was introduced to fill visual space.
- Independent comparison of admin screens **43–56** uses all 14 genuine Chromium frames from a separate local QA flow against the 14 approved artwork files at 1440 × 975 CSS px. Same main title, navigation pattern, card/table placement and dialog hierarchy, with expected differences in real fixture values, full scope-gated actions, case references, text wrapping and audit row counts. This is visual review, **not** a pixel-equality claim. The private-matches comparison similarly distinguishes actual synthetic data from the illustrative populated artwork.
- Rerun: from repo root, set up the normal Playwright dependencies and run `npx playwright test e2e/exchange-acceptance.spec.js --project=chromium --workers=1`. A local Chromium executable may be supplied through the Playwright launch configuration. Backend fixture state is disposable and stays on loopback. No production deployment, actual provider environment, registry transfer, external penetration test, legal decision or real participant pilot is part of this sign-off.

### Second-pass visual findings and retests

All **80 numbered views** were compared at 1440 × 975 against the original 2× artboards: 66 customer views rendered by the application using synthetic API response fixtures and 14 admin views rendered with the sandbox workflow. Reachability of every synthetic exception is NOT proof an approved external provider can generate it.

The highest-impact actual UI defect was a completed refund still showing a new-looking amount to fund. A real browser test failed on the old build and now passes: after the provider simulator reports £307.50 refunded and £5.98 retained charge on £313.48 paid, the customer sees the refund and no new funding amount; no success commission is recognised. A separate test with the provider amount wrong by one penny enters reconciliation and cannot proceed. Updates also shortened staff case references, moved transaction-specific outcomes ahead of historic quote information, and revised the pending/seller/saved-order layouts.

**Design exceptions:** real login, MFA and password reset reuse the existing identity flow; the private workspace must not counterfeit a provider portal, registry response, tax invoice or live MFA code. The approved 01–80 views are art direction, not a byte-identical image baseline. Per-screen differences remain where actual data, permissions, source status, fewer real rows, delegated authentication or provider boundaries require them. Exact screenshot equivalence, cross-browser support for every view, assistive-technology certification and live production/counterparty acceptance are **not claimed**.

Follow-up: the existing application and organisation-management scenarios now also save/resume an application, erase a previously saved field and verify it remains erased after reload, protect the draft from another tenant, save and reload independent notification-category preferences, and withdraw an invitation in the browser. The invited account cannot claim it afterwards. Both expanded scenarios passed on Node 22/Chromium. The updated customer render set reflects a centred pending card, filterable request list, dedicated seller and saved-offer views, category preferences and status-specific settlement/hold/refund panels.

Accessibility regression: axe-core initially reported a serious label/visible-name mismatch on avatar controls in all six sampled views. Both control labels now include the visible initials. The final WCAG 2/2.1 A/AA automated scan found **zero serious or critical violations** across public landing, buy request, active match, preferences, admin overview and verification queue. This automated smoke check does not replace testing assistive technology with users or wider browser/device coverage.

### PR #52 follow-up review — 27 December 2026

The original remote PR revision `10c17fdb517f20034bdfb77c4b879f872d6fe82b`
did **not** pass all GitHub checks. The Exchange GitHub workflow passed 128
backend assertions but only 15 of 16 Playwright scenarios, timing out on the
support page after a team-invitation withdrawal. A separate website acceptance
job failed the legacy shared navigation contract on the two intentionally
independent Exchange templates. Successful earlier local tests therefore did
not constitute a remote acceptance result.

The follow-up local run of the expanded Exchange Playwright suite passed
**21/21, no skips/retries (38.1 s)** on Node 22.24.0 and Chromium 147. It uses the
actual participant/staff HTML and scripts and actual Exchange HTTP router,
synthetic fixture accounts and an ephemeral store. Changes:

- Explicitly wait for the rendered route and confirmed UI state, not simply an
  earlier heading or a persisted database mutation. A forced delayed HTTP
  response proved an already completed preference mutation cannot navigate
  away from the customer's new support dialog or erase its unsent input.
- Use the canonical `/exchange-admin` route in the fixture. Legacy shared
  website navigation is still tested; only the two named Exchange workspace
  templates have separate standalone shell assertions. The complete source
  navigation contract passed 308/308 local checks. Runtime access restrictions
  are separately checked by actual page/API boundary tests.
- Require full application details and reject another applicant's uploaded
  synthetic evidence reference. Exercise valid canonical PDF evidence for
  verified fixtures, not only a text placeholder.
- Verify that choosing 30 September 2027 yields the correct UK end-of-day
  timestamp (`2027-09-30T22:59:59.999Z`), changing only an order's price
  preserves an unchanged precise expiry, and both buying and selling matches
  are reachable for a dual-role participant.
- Exercise password, invalid authenticator code, restart/new challenge and
  successful OTP return using real NowTrades auth HTML/JS for member and staff.
  The login endpoints in this local browser fixture are simulated; actual
  password verification, OTP and signed sessions are checked by the separate
  PostgreSQL-backed real-app integration test. All external browser requests
  are blocked in these auth scenarios.
- Wait for each representative page's specific heading before accessibility
  scans. All six again had zero serious/critical automated WCAG findings.

The Exchange CI gate is now triggered for every pull request targeting the
staging branch, including shared-auth/dependency changes, and runs the staff
browser interaction smoke test and retains browser reports on failure.
These local results are not a statement that a subsequent remote revision has
passed CI. Exact visual equality to the 80 artboards and real-provider, registry,
legal, operational and security readiness remain explicitly separate gates.

The original plan's §8 requires consistent public navigation and footer. For
the isolated sandbox the approved mock-up's focused Exchange-specific shell is
deliberate, independently tested and unavailable in production. The public
production entrance needs the agreed common site navigation/footer before
launch. The plan's §6.16 and §9 also call for scheduled surrender/deadline
reminders, background provider reconciliation and durable delivery/retry;
synthetic notification preference settings, foreground refresh and atomic
lazy reservation-expiry checks are not evidence of running external jobs.
The live adapter, actual tax treatment, lawyer-approved contract, real document
retention/encryption/scanning, provider callback authenticity and recovery,
production backup restore, external penetration testing and pilot remain
launch prerequisites in their own right.

The further expanded 24-scenario browser register includes an actual UI path
for four customer accounts (two originators plus two independent signatories):
accept terms, consent to private introduction, sign the exact synthetic
contract, approve the quote, see the explicitly simulated escrow handoff,
submit both synthetic PDF transfer records, observe independent reviewer and
provider fixture outcomes, and download the completed scoped receipt pack.
Its contents were checked for the matching synthetic remittance reference.
There are also regressions for optional buyer limit pricing and an invited
new account's authenticator enrolment: setup key and ten recovery codes appear
only during setup and are cleared on confirmation, Exchange access still
fails until a fresh password/OTP session, and the new organisation must still
apply for verification. Actual login and factor verification remain covered
separately at the server boundary. The 24-scenario local run had 23 passing
scenarios and one outdated suspension-denial expectation; the new governance
hold correctly returns HTTP 409 with `ORGANISATION_ON_HOLD` rather than 403.
The corrected exact-code assertion passed its isolated rerun. No unsafe
transaction was admitted on either run.

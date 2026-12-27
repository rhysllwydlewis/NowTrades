# PR #52 independent source review

Reviewed baseline: `10c17fdb517f20034bdfb77c4b879f872d6fe82b` against
`d908c5195150b136edd8515d2fb0fde87633a072`. This is a fresh, rotated review
of source (not just an end-to-end smoke check). The PR must not be merged
whilst review findings, the targeted sandbox suite or the existing site
acceptance suite remain unresolved.

## Review workstreams

| Stream                   | Code and evidence                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Domain and money         | Commands, transition invariants, pence/half-units, reserved holdings and expiry, provider and registry boundaries, domain tests         |
| API and storage          | Router, per-account scope, service projections, application and invitation data, audit, idempotency, compare-and-swap, documents, tests |
| Participant              | Browser route/render and form flows, date handling, disclosure, error/empty/loading states, accessibility, responsive styles            |
| Operations               | Admin/governance and projected scope, independent review and reconciliation actions, casework, operations and browser tests             |
| Security and integration | Existing authentication, real browser OTP, session freshness, redirects, route/static gates, production isolation, regression tests     |
| Independent QA           | CI configuration, test assertions, cross-site navigation, real auth and PostgreSQL tests, plan coverage and evidence                    |

## Confirmed issues at reviewed baseline

- **P1 — browser login and reauthentication:** password login challenge
  was not completed through the browser and stale OTP sessions could cycle
  between the auth page and Exchange. Existing generic auth/2FA boundaries
  also need confirmation against challenge tokens and factor changes.
- **P1 — settlement lifecycle:** a signed/quoted but unopened expired deal
  could strand reservations; distinct post-delivery hold and referee states
  must maintain an independent settlement/exception path without creating
  payout authority or undoing a registry transfer.
- **P2 — operations:** least-privilege verification staff had no holding
  recheck queue; missing safe expiry/cancellation/refund/archive actions;
  expired verification and reconciliation summaries could mislead.
- **P2 — participant:** both buy/sell matches were not discoverable in a
  mixed-role organisation; UTC date conversion rejected legitimate UK
  summer deadlines, and edit could shift an existing expiry. Draft steps,
  held-state explanations, navigation races and print disclaimers needed
  review and correction.
- **P2 — API:** contract version checking before authorisation exposed a
  resource-existence distinction; restricted staff and current invitation/
  account/evidence checks needed tighter scope and validation.
- **CI:** the dedicated suite's 128 Jest tests passed, but one browser
  scenario failed because a late mutation could take the browser away
  from the intended route. The old shared-navigation template contract
  failed on the two separate, guarded Exchange shells. The test must
  verify their focused workspace shell deliberately rather than discard
  the whole navigation contract.

The repository's independent automated code reviewer also flagged the
missing browser OTP step, the UK deadline and verification queue. The
static checker reported short identifiers, shadowing, implicit casts,
initialisation, return consistency and high complexity in the domain
and governance functions. These findings need real remediation or an
explicit documented residual risk, not a linter suppression.

## Acceptance and limitations

Reproduce and correct each material issue, add a failing-before/passing-after
assertion, then rerun the complete focused suite, independent browser
scenarios and existing-site checks against the revised commit. Run syntax,
lint, formatting/cache fingerprint and source-contract checks. The separate
sandbox uses dedicated chrome consistent with the approved render; the
public commercial navigation and launch integration remain a production
review decision. Real payment, official registry and identifiable production
data are intentionally disabled pending written provider/legal and security
approval. No screenshot, unit test or local demo establishes those approvals.

## Remediation evidence

The review was divided among six specialists, with rotated ownership of
domain/API and participant/operations sources. The separate repo reviewer
reported three overlaps with this review. Material new checks include:

- Distinct party and staff review authority, explicit closure of expired
  unfunded/no-provider deals, audited lazy cleanup for unbound reservations,
  hold precedence, independent provider confirmation for refund/decline and
  post-delivery referee reconciliation. Domain and security tests passed 50/50.
- Applicant data validation, draft and evidence canonicalisation, current
  invitee eligibility, internal staff notes vs applicant support, both
  cookie Origin scheme/host and expected browser actor checked before
  mutations. The API review passed 40 targeted tests before the added
  explicit internal case tests (25 support/API tests subsequently passed).
- Completed password-to-authenticator UI, exact Exchange return path,
  credential-change revocation, no unfinished or typed-purpose JWT as
  session (including realtime authentication). A stale browser mutation
  cannot navigate away from another route or close another form.
- UK calendar-day expiry, unchanged expiry on unrelated edit, both buy/sell
  matches and optional buyer price, truthful held-state journey, frozen
  form snapshots, actor-checked sample upload, session/page restoration
  scrub. This is an application feature, not a provider connection.
- Scoped staff actions to review, expire, cancel, request refund, close
  bound unfunded deal with independent approval, and archive; actual
  sandbox refund records displayed separately from expected amounts;
  least-privilege holding-recheck queue; account-switch guards; governance
  split into named handlers.
- Dedicated CI runs on each staging-target PR because shared auth,
  persistence and routing changes matter; explicit standalone shell
  assertions replace only the two inapplicable shared-nav classifications.
  Existing shared navigation is still required on all other pages.

At an intermediate integrated revision, the full-app Node 22 PostgreSQL
suite passed **208/208 tests in 16 suites**, including the original site
login and exact settlement using isolated local storage; the existing
site's separate smoke suite passed **568/568**. Independent Chromium
passed **21/21** scenarios including a forced late-response race, expiry,
mixed matches and the real authentication-page DOM journey with synthetic
HTTP fixtures. Expanded staff Chromium passed **37** checks with no page
errors. The corresponding assertions and route contracts are committed
in the PR as revised; final head and remote CI must still be checked.

### Final local result

The final integrated Node 22.24.0 review run passed **261/261 focused
assertions in 20 suites**. In the actual full NowTrades application, a
disposable PostgreSQL-backed new invited account completed password login,
authenticator setup and code verification, then remained excluded until
fresh password + OTP sign-in. Two concurrent uses of one recovery code
produced exactly one successful ordinary session; it still could not
enter Exchange. Real PostgreSQL reservation and exact synthetic settlement
remained green. No real payment or registry was used.

The independent local Chromium run passed **24/24 scenarios** in one
complete 1.2-minute run, no skips or retries. This includes the full
participant click-through to a synthetic confirmed settlement/receipt
with two separate signatory accounts, UK expiry and optional buyer price,
mixed-role matches, stale and newly enrolled authenticator flows
(actual auth page/scripts with explicit loopback HTTP fixtures), file
ownership, holds, refunds and delayed mutations. The staff Chromium run
passed **39/39**, including actor-switch mutation refusal and scrub,
independent closure and verify-only actions. Navigation source assertions
passed **308/308**; six route-specific automated accessibility scans
reported zero serious/critical findings. These are distinct, partly
overlapping suites; do not sum them as unique bugs or claims of complete
production or accessibility certification.

Approval for real money and registry transfers remains deliberately
outside the tested sandbox. Remote CI, external code review and static
analysis must be rechecked against the revised PR head before staging
merge.

### Remote acceptance and static-analysis follow-up

GitHub Actions on revision `1c14915eb1c83dbde86803de7d6fa521631388c9`
confirmed 261/261 focused tests, 24/24 independent browser cases, and
39/39 staff checks with no page errors. The wider website/browser and
backend, cross-browser, artwork/asset, integration and Lighthouse
workflows also passed. The three original automated review findings
were individually verified against the fixed behaviour and resolved.

The JavaScript static analyzer still reported 11 new inline findings
on the domain refactor. Declaration order, explicit void exits,
property shorthand and an overly complex deal-projection callback
were corrected without lowering the checker or removing protections.
A comparison against the previous exact revision exercised 3,484
deep-equivalent privacy projections over 13 deal stages and hold
variants, 128 staff-scope combinations and member/outsider roles,
including active and expired eligibility. All passed, as did a further
91 focused domain/API/security/governance tests. The final static
analyzer and CI checks must pass on the resulting revision before
staging acceptance.

A separate reviewer independently executed 1,075 differential command
result/state/error comparisons and 26,081 exact scoped projection
comparisons against the same previous revision over 50 lifecycle/
verification matrices and all 512 staff-scope subsets, plus member,
signatory, auditor, suspended and unrelated-user variants. The reviewer
also independently ran 42 passing pure domain/security tests and
reported no authorization, privacy or settlement regression.

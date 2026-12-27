# Exchange visual fidelity and quality follow-up

User asked for the next review to match the 80 approved artboards
one-to-one or better and address the failing DeepSource check.

The approved PNG artboards are 2880 × 1950 (2×); implemented captures use
the equivalent 1440 × 975 CSS viewport. Artboards are compared with the
actual application HTML, CSS and JavaScript at the same viewport. The
synthetic gallery establishes visual presentation of the specified
states; the separate browser/API and full application PostgreSQL suites
establish reachable functionality and security. Neither authorises a
real payment or CHMM registry transfer.

## Quality baseline

DeepSource run `beced64f-9374-4e92-96ad-f1365ad8f4cc` on the previous
GitHub revision `38a818c1404ff4fb649f7be563feb59086cf9e94` reported
225 JavaScript findings, 138 resolved, six major and zero critical.
The analyzer also explicitly warned that the parent branch did not have
its own pull request and the baseline might report ancestor-branch issues.
Inspection of the dashboard (not only the inline review comments) located
newly added Exchange controller/view/admin/service findings as well as
older shared application code. The major declaration-order and unused
catch-binding findings are corrected. Review teams are improving
descriptive bindings, returned values, declarations and coherent function
boundaries while testing actual behavioral equivalence; no rule has been
lowered or suppressed.

For visual acceptance, match brand, navigation, layout, hierarchy,
spacing, type, color, panels, dialogs and actual controls. Do not invent
an external provider status, fake an invoice, alter a reserved deal,
grant signatory authority, remove MFA or reveal undisclosed counterparties
to imitate a mockup. These purposeful safety improvements are explicit
exceptions rather than concealed visual mismatches.

## Follow-up implementation and independent tests

- Six major declaration/order or catch-binding findings fixed. The JavaScript
  controller, admin UI, views, service, documents, routes, authentication
  middleware and WebSocket code were refactored and checked for meaningful
  behavior, including stable privacy projections. The shared legacy app also
  received a bounded readability cleanup; the baseline reported legacy lines
  unchanged by the original Exchange implementation. Existing destructive-action
  confirmations are not removed merely to silence style findings.
- Focused local Node 22 / disposable PostgreSQL 17 run: **280/280** tests,
  21 suites, including actual application API, PostgreSQL store and provenance
  tests. Existing unrelated NowTrades smoke suite: **568/568**, 54 suites.
  Asset URL guard against the exact PR target found no violations across 174
  tracked pages, and changed production JS passed repository ESLint with
  its custom rules directory. No analyzer configuration changed.
- Exchange-focused sign-in, fresh MFA, and password recovery use the actual
  authenticated NowTrades flow; the regular auth view is retained unchanged.
- Signed-in application, verified identity and team permissions, agreement
  approval and funding states now use scoped authoritative projection data.
  Document search and filtering, related-deal support and per-account versioned
  read receipts are real interactions. The settlement statement, funding
  discrepancy and completed refund record are explicitly synthetic sandbox
  records, not fabricated registry/provider confirmations or tax invoices.
- Known concept differences are deliberate: no remembered-MFA bypass,
  no unsigned payment release, no action altering a reserved offer,
  no invented external evidence or exposed private identities. The approved
  artboards are paired with actual screenshots rather than substituted
  for them. Different fixture data and the actual safety constraints mean
  no literal pixel identity or live-trading readiness is asserted.

The initial full 80-state inspection and independent visual redesign covered
member views 01–42, staff views 43–56 and exception views 57–80. Final capture,
browser verification and GitHub analyzer rerun are recorded separately.

## Final visual pack and security regression

All 80 numbered reference images were compared against browser-captured
implementation screens at 1440 × 975. All captures completed without
horizontal overflow or uncaught page errors. The comparison pack includes
four 20-page PDFs and an 80-PNG archive with per-screen notes and SHA-256
manifest. The final layout corrections include centered required access,
a consolidated support FAQ, and the responsive three-column deal metrics.
The comparison uses synthetic scoped state; visible real data, accurate
operator permissions and additional transaction history necessarily differ
from some example labels. Review does not assert pixel identity.

The independent full browser run discovered a real race in pre-existing
auth forms: before the deferred JavaScript handler installed, native
form submission could send named credentials in a GET query. The fix
requires an explicit same-origin POST fallback, inert credential forms
and disabled submit controls until the actual handler is attached.
It also protects standalone password reset/recovery and settings and
other named credential forms. Regression tests cover the no-JavaScript
and missing-script cases; the actual targeted browser rerun passed 6/6,
including enrollment followed by fresh OTP, scoped reset and protected
navigation. Staff browser pass: 39/39. The full fresh browser run and
latest GitHub checks remain required before staging acceptance.

## Second DeepSource follow-up

Latest published run `4adae528-6789-490c-b4c5-5cbbbcc20ea6` on
`2e3006d` reduced JavaScript findings from 225 to 35 (84% fewer).
Python, Docker and Shell passed; all eight current GitHub Actions workflows
completed successfully (including Exchange sandbox, cross-browser and wider
browser/backend acceptance). The final focused PostgreSQL/API suite passed
**301/301** in 22 suites. The full UI run passed **27/27** and staff **39/39**.

The remaining dashboard findings identified old shared-app native prompts,
two legacy high-complexity setup handlers, unused chart instance, a short
binding/initialisation follow-up in the view module, a Promise idiom in
the test store and unused forgot-password catch binding. These have been
addressed without lowering the analyzer or removing destructive-operation
confirmation. The view refactor produced **19,200 exact matching HTML and
projection comparisons**, preserving the delivered visual pack. Thirteen
isolated behavioral regression tests cover confirmed/cancelled deletes and
demo resets, error/connection states and correct chart lifecycle. The
supplier save split retains required-field and postcode validation before
payload submission, while credential setup preserves the new ready gate.

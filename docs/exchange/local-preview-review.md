# Independent local-preview PR #53 review

Scope: the local preview changes relative to verified staging merge
`e882b33c`. All six specialist workstreams reviewed the source and relevant
shared dependencies, not just the changed UI. The user requested local-only
operation; the hosted feature remains disabled and no Render setting,
production data or external settlement integration was changed.

## Findings and remediation

| Area                      | Verified finding                                                                                                                                       | Remediation                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local request boundary    | Credentialed development CORS allowed a sibling localhost port to read scoped session/workspace data.                                                  | Strict same-origin/fetch-site checks before global CORS and independently on Exchange API, including preflight and reads; approved direct entry navigation remains possible.                     |
| Startup                   | A preview marker loaded via dotenv could differ from the value used to select the listener address.                                                    | Stage ordinary env loading; refuse dotenv activation and malformed flags before starting HTTP/DB; require explicit isolated launcher config.                                                     |
| Windows paths             | Windows-equivalent static filenames could evade the POSIX-only page guard.                                                                             | Conservatively gate encoded separators, trailing filename aliases, alternate-data-stream forms and ambiguous short aliases before static fallback.                                               |
| Database                  | The seed and adapter isolation checks differed; a cached adapter might be re-used after environment changes.                                           | Shared exact target validation, deny overrides and stale pool targets before any initialization, and enforce one-time atomic rollback.                                                           |
| Authentication/navigation | Stale concurrent authentication checks, cross-tab logout signals, same-ID role changes, and responsive disclosure state could leave an old menu entry. | Generation-bound auth results and active session checks, immediate fail-closed invalidation, responsive recheck and keyboard dismissal.                                                          |
| Local network             | An unrelated credential-free server-side endpoint could still request an external postcode service.                                                    | Scoped launcher-process loopback network allowlist and browser CSP, with separate integration path denial; no live provider requests.                                                            |
| Launcher lifecycle        | Credentials written incrementally and interrupted initialization could leave owned private files or database processes behind.                         | Atomic owner-private manifest publication; guarded removal of original file only; track and reap initialization, database and HTTP lifecycles before deletion; no immediate forced process exit. |
| Test evidence             | Default browser artifact directories could capture local credentials on failure; launcher startup/teardown gaps were not covered.                      | Isolated private output and logs, strict cleanup checks, real restart/credential rotation and interruption regressions.                                                                          |
| Generated menu            | Hard-coded auth-state cache key caused regenerated 404 header drift.                                                                                   | Derive asset versions from actual content; regenerate all 128 changed HTML templates with fingerprint-only updates.                                                                              |
| Windows setup             | npm platform package naming and failed source-directory navigation.                                                                                    | Correct official Windows package name and fail closed on inaccessible working directory.                                                                                                         |

Prior PR head `a353485` passed its isolated GitHub acceptance job (600
unit/integration tests, 27 browser, 39 staff, three real local preview
scenarios). The wider browser preflight identified generated navigation
drift and DeepSource reported 12 static findings; both are corrected in
the review follow-up, with final current-head CI required.

Independent focused evidence on the reviewed source: actual PostgreSQL rollback
and re-open, eight synthetic accounts and two distinct private offers,
re-seeding refusal and stale-pool rejection; 105/105 targeted root tests,
47 security checks, 28 API tests, 72 database/domain checks, 20 navigation
scenarios, and four actual network-boundary tests. Counts overlap and are
not additive. The actual native Windows executable launch is not verified;
Windows wrappers and the official pinned PostgreSQL package were source
checked. No claim of protection from malicious native software on the same
computer, live credit-transfer capability, or actual paid settlement is made.

The final expanded launcher acceptance run passed on the locked reviewed
implementation (`92310aa`): real interrupted-bootstrap teardown, preserved
preexisting and replaced manifest files, two separate fresh PostgreSQL
launches, regenerated IDs/passwords/TOTP keys, old-session rejection,
genuine MFA and actor/CSRF enforcement, 320px and desktop navigation,
responsive Escape/focus, real cross-tab account switch, private output,
network and origin isolation, and deletion of both disposable runtimes.
All three integrated browser scenarios passed. This is evidence of the
local Linux launcher and the actual application; it is not a hosted
deployment or a Windows execution claim.

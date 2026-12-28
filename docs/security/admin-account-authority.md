# Administrative account authority and recovery boundaries

## Manual authority changes

The configured or seeded owner is a **current, verified administrator account**
recognised by the existing owner configuration, not a role string or a custom
permission. Only that owner may create another administrator, grant or revoke
administrator roles, change operational roles (admin, moderator or support) in
Admin API v2, or manage custom permission grants. The current signed credential
and current persisted owner record are both checked before those mutations.
Ordinary administrators keep their existing operational permissions; staff with
an explicitly granted ordinary custom permission can use that permitted route.
Grant/revoke-administrator permissions themselves cannot be delegated, including
through stored custom permissions. A raw role of `owner` is not an owner identity.

The separately configured, verified-domain login policy remains the documented
automatic role path; this change concerns **manual administrative mutations**.
The owner must not be disabled, edited, deleted, impersonated or demoted through
a generic admin tool. Staff should update their own identity and credentials
through the supported account-security process; ordinary administrative user
recovery operations must not be used to change another staff member's identity.
The owner can manage operational roles through the dedicated role controls.

## Durable changes and existing connections

Every privileged role or custom-permission mutation checks the freshly read
target and compare-and-sets its current identity or permission revision. It
must not count a failed write as success. Granting/revoking privileges or
changing a verified account's email or verification status advances
`accessChangedAt`, invalidating earlier signed sessions (including enrollment,
challenge, optional access and socket proofs). Affected live sessions are also
disconnected. The customer's new email address is pending verification; old
reset and verification links are cleared.

Both legacy administrative aliases use the same protected suspension and bulk
verification handlers. An absent, protected, ineligible, duplicate or unsuccessfully
updated account is not counted as changed. Partial batches report the successful
and failed counts separately, and staff accounts are not selectable for ordinary
bulk mutation in the Users Centre.

The owner-facing UI checks the server-authenticated owner flag. Grant/revoke
actions, administrator creation and account-recovery forms are not offered where
the corresponding authority is absent. These presentation checks do not replace
the server authorization checks.

## Regression coverage

- `tests/integration/admin-owner-authority.test.js`: real signed synthetic HTTP
  requests through both legacy aliases and Admin API v2, including current stored
  owner changes, ordinary administrative and explicit support permission checks,
  stale credential revocation, protected target refusal and role race.
- `tests/integration/admin-account-safety.test.js`: signed admin restrictions and
  verification, both legacy-first and current-first bulk route mount orders, exact
  saved counts, failures and protected target race.
- `e2e/nowtrades-admin-owner-controls.spec.js`: real static admin templates/scripts
  with synthetic API responses, owner and ordinary administrator role controls,
  protected detail and bulk selection, layout at 320, 390, 768, 1024 and 1440px.
  Browser presentation fixtures are not a substitute for the signed HTTP tests.

No real user was created, modified or deleted by the regression fixtures. No
provider email, real payment or external service is needed for these tests.

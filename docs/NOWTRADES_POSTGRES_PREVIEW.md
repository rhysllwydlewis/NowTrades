# NowTrades private PostgreSQL preview

This branch preserves the original EventFlow pages and application routes. PostgreSQL on Neon is the only connected database. The legacy document API is implemented by a small adapter over JSONB collections using parameterized SQL, row locks and a query interpreter. The legacy `mongodb` mode discriminator remains solely to select the document-query codepaths; it is not a live MongoDB connection.

This is a small-data private development adapter, not a production database migration. Nonunique indexes are metadata; geospatial queries, arbitrary aggregation/write stages, transactions outside the supported withTransaction API, change streams, and advanced administrative operations are not guaranteed. External email, payments, OAuth, and AI remain disabled. Do not store real customer data. Review compatibility and implement typed SQL tables and query-level indexes before production.

Render starts the original Express application behind the existing private access gate. Startup checks must pass actual login/session/dashboard for both demo roles before health reports ready. Credentials are supplied via Render environment only. No original EventFlow deployment or database is accessed.

The private gateway marks trusted requests for the isolated fictional-account signup path, which permits reserved example domains only and does not send verification mail. Existing sample suppliers retain their test markers and are visible only under the private preview policy. Extended smoke checks exercise original public pages, admin login, search, marketplace, registration, plans and calendar write/read/delete. These tests are diagnostic and do not substitute for full browser or production migration testing.


## Backend acceptance and retention

When a PostgreSQL URL is configured, and in production or private preview, the unified store must not fall back to local files on failed startup or failed whole-collection reads/writes. Only unconfigured offline development and unit tests may use local files. Remote connections require verified TLS. The CI opt-in permits only a query-free loopback URL for the disposable nowtrades_e2e database with all acceptance flags set. Never point acceptance tests at a real database.

Single-field date TTL indexes are now applied on reads and before validating writes. The adapter sweeps expired documents every minute while connected, under a row lock per collection; locked collections retry on a later sweep. Offline time, contention and database errors can delay physical removal. This is not a guaranteed deletion deadline or a substitute for authorisation. TTL does not interpret text timestamps as dates.

Run `node --test scripts/neon-adapter/acceptance.test.cjs` in the isolated backend job after installing root dependencies. It checks a fresh Node process reading and modifying typed data, concurrent increments, rollback, transaction visibility, expiry and unique-key reuse. It does not verify production recovery, throughput, migration, backups or external integrations. All records in each collection remain in one JSONB row; whole-collection read-modify-write callers can still lose concurrent edits.

### Preview sign-in roles

On the isolated Render preview, the sign-in page can fill the email for three fictional role accounts. Set independent, strong passwords as service-level secrets on **nowtrades-demo** only: `DEMO_CUSTOMER_PASSWORD`, `DEMO_TRADE_PASSWORD`, and `DEMO_FIXTURE_ADMIN_PASSWORD`. Do not copy them into production configuration, source, HTML, screenshots, or test logs. Share those one-off test credentials privately with the account owner only.

An unset role keeps its randomly rotated fixture password and cannot be selected. The separate private owner login is unchanged. Selecting a role fills only the email; the normal app password and access checks still apply. After deploying, verify each role via a separate session and confirm the sign-in HTML contains no passwords.

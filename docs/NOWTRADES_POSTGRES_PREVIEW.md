# NowTrades private PostgreSQL preview

This branch preserves the original EventFlow pages and application routes. PostgreSQL on Neon is the only connected database. The legacy document API is implemented by a small adapter over JSONB collections using parameterized SQL, row locks and a query interpreter. The legacy `mongodb` mode discriminator remains solely to select the document-query codepaths; it is not a live MongoDB connection.

This is a small-data private development adapter, not a production database migration. Nonunique indexes are metadata; TTL expiry, geospatial queries, arbitrary aggregation/write stages, transactions outside the supported withTransaction API, change streams, and advanced administrative operations are not guaranteed. External email, payments, OAuth, and AI remain disabled. Do not store real customer data. Review compatibility and implement typed SQL tables and query-level indexes before production.

Render starts the original Express application behind the existing private access gate. Startup checks must pass actual login/session/dashboard for both demo roles before health reports ready. Credentials are supplied via Render environment only. No original EventFlow deployment or database is accessed.

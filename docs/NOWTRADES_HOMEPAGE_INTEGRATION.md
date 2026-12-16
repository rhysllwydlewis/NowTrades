# NowTrades homepage integration

Homepage variants share the same responsive markup, current-origin links, EventFlow authentication/nav, category registry and quote modal. No sample reviews or fictional tradespeople. Direct quote requests use the existing persisted quote flow; this is not a public jobs board. Featured records come from /api/v2/search/suppliers and must have valid server-supplied publicProfilePath. Categories are registered in model, browser registry, supplier form and empty-database seed. New categories require an isolated empty database; do not run old EventFlow data migration against production. 

## Release blockers
- Provision separate database, auth secrets, email sender, OAuth, Stripe, upload storage, analytics and deployment. Review copied CI and deployment config; do not connect EventFlow production credentials. 
- Complete rebranding of all remaining destination pages, legal copy, SEO, category-specific rules, admin and supplier registration, email templates, pricing and seed demo fixtures. Remove event-specific test expectations, wedding pages and feature flags. 
- Public job posting is not implemented by EventFlow's directed quotes API. Homepage uses Request Quotes instead of promising a job board. 
- Replace illustrative hero and category art with approved photographic assets matching the render. Social links remain absent until real accounts exist. 
- Run full CI and browser E2E against an isolated staging environment; verify actual registration, search, postcode matching, notifications, quote persistence and email deliveries. 
- No production deployment or live customer-data migration from this branch.

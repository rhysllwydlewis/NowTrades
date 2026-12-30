# Account data requests

## What the Settings download covers

Account information → **Download profile and preferences** makes one JSON file from the current signed-in account. It includes saved identity/contact fields shown in Settings, account ID and role, and effective notification preferences (including newsletter status). It reads the user's account and newsletter status by verified stored email. Absent profile fields are null. Unverified accounts have an `email-unverified` status without a newsletter lookup. It never reads another collection to assemble a dossier or writes a new stored export.

The named profile fields are documented in `services/accountSettingsRead.js`. The file does **not** contain photos, messages, projects, moderation records, security credentials or payment data. It is not the answer to a request for all personal data. The separate **request a copy** link works for a wider request, including people who cannot sign in.

## Handling requests that need a person

1. The contact form writes to `contact_enquiries`. Use **Admin tickets → Contacts**; do not assume an email was delivered. Identify the case by its enquiry ID. Record its actual receipt time, assigned owner, requested scope and applicable deadline in the restricted case process. Do not use open repository issues for case information.
2. Check who is requesting the data and their authority, including representatives and people without accounts. A typed email address is not proof. Use the operator's approved proportionate verification process. Never ask for passwords or recovery codes. Do not release anything until the recipient and delivery method are confirmed.
3. Search by verified identifiers and historical identifiers as appropriate; record the sources searched. The table below is a starting inventory, not proof of coverage. Recheck current stores, object storage, queues, enabled processors and backups before marking scope complete.
4. Separate the requester’s own records from material involving other people. Do not send complete shared threads, internal moderation notes, raw database rows, provider payloads, secrets, authentication data, private addresses belonging to others or another party’s contact details as an unreviewed export. Record the decision for each applicable record.
5. Have a second authorised person check the material and intended recipient where available. Use the approved private delivery channel; ordinary admin email replies are not the place for a personal-data bundle. Record resolution and delivery evidence separately from the bundle; clear temporary copies under the agreed handling policy.
6. For deletion or restriction requests, distinguish **account closure**, **deletion**, **anonymisation**, **retention**, and **processor/backup follow-up**. Capture which happened for each applicable source, the reason and owner for exceptions, and how retries or restore handling work. Never promise an immediate purge of every copy. Escalate conflicting obligations rather than inventing a retention period or deleting evidence.

| Record family to check | Examples in this codebase | Review needed outside the Settings download |
| --- | --- | --- |
| Identity, preferences, newsletter and media | users, newsletterSubscribers, photos and avatar storage | Check prior/alternate identifiers and storage references. Do not disclose authentication material. |
| Project workspace and shopping | plans, notes, bookings, shortlists, savedItems, savedSearches, marketplace_listings | Separate owned records, collaborator content and local-only/device records; check the feature's current store. |
| Trade and communications | suppliers, packages, enquiries, quoteRequests, reviews, threads, messages; Messenger v4 | A supplier may be an organisation; a conversation can have several participants. Verify role/identity, not just a matching display name. |
| Community, reports and operations | community_* collections, reports, audit_logs, tickets, support_tickets, contact_enquiries, notifications | Keep other participants, reporter identities, internal information and restricted records for individual review. |
| Commercial/provider and technical | subscriptions, invoices, payments, partner and Exchange records, selected vendors, logs and backups | Check live integrations separately from preview fixtures. Provider, legal/finance holds, backups and restore procedures need a named owner and an approved schedule. |

**Before production:** assign an operator and backup, settle the retention/exception schedule and delivery procedure for every active record family, confirm processor contacts and restore treatment, and rehearse with disposable records. A successful Settings download or account closure does not certify any of those steps.

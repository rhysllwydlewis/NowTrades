# Supplier badges

Public supplier profiles show current earned badges, separately from plan, listing recognition and document checks. Earning an Expert badge does not verify a qualification.

| Public badge | Default rule |
| --- | --- |
| Established | 10–24 recorded completed jobs |
| Experienced | 25–50 recorded completed jobs |
| Expert | 51+ recorded completed jobs (the existing Expert threshold) |
| Top Rated | At least 3 published reviews; average at least 4.5/5 |
| Fast Responder | At least 5 actual first replies in customer-started Messenger enquiries, average strictly below 24 hours, and no enquiry unanswered for 24 hours or more |

**Recorded jobs** is the non-negative, whole completed-job count set through the audited staff action on the supplier, not jobs a trade claims, bookings inferred from enquiries, or linked job-completion receipts. A staff correction can lower the rank or remove it entirely. Only the highest qualifying experience rank appears. Top Rated and Fast Responder can be held together and with a rank.

**Reviews:** The evaluator uses published legacy and current reviews for exactly this supplier. A v2 moderation decision takes precedence over stale legacy flags. Drafts, rejections, missing ratings and another supplier's feedback do not count. Ratings are whole stars from 1 to 5. A moderation change or a new rating can change the badge.

**Replies:** Source is the active Messenger v4 conversation/message model, not legacy inbox collections. Use the last 90 days of two-person direct, enquiry or marketplace threads, started by a customer, where the supplier is the other participant. Count each thread once. Use the first non-deleted text/image/file from each side. System events, support threads, outgoing sales conversations, repeat messages in the same thread and privately hiding/archiving a thread are not new successes. Fresh unanswered enquiries get a 24-hour grace period. If over 1,000 candidate threads are found inside the window, no Fast Responder claim is displayed from a partial sample and no new award is stored; an existing stored award is held until a complete observation confirms or revokes it.

**Other recognition:** Founding is historical, not a current subscription or performance level. Signup eligibility begins at launch and ends six months later; an existing award is not removed for inactivity. Featured, plan labels, approved listing, verified contact and document checks stay separate. Public liability, DBS and licence badges must follow the dedicated staff evidence flow; the performance rules do not grant them. The built-in catalogue has eleven definitions including five earned milestones. Custom awards are not discarded by rank reconciliation and appear separately under Other awards. Custom rules may be stricter, but a built-in performance label cannot be awarded below its published minimum.

**When changes show:** The next public profile request calculates the view from current facts without writing anything. Listing or searching the directory does not trigger one evidence query per result. Missing or unavailable evidence does not certify an achievement; other known signals remain displayable. The stored award IDs reconcile on owner/admin evaluation and the normal scheduled batch (24 hours by default, configurable in whole hours up to the Node timer limit). A failed batch does not replace an account's badges with fabricated zeroes. Other persisted badge consumers may reflect the last successful reconciliation. The daily worker paginates 100 supplier IDs at a time up to its starting high-water mark, compares one account at a time, and skips overlapping scheduler ticks in the same process. The current document adapter still processes collection snapshots internally; no indexed production-volume performance claim is made here.

**Verification:** Focused unit tests cover the boundaries, both review schemas, real v4 samples, reversals, legacy seeded aliases, source failures and concurrent manual changes. The isolated backend browser journey changes a staff-recorded count then checks the public API and actual profile UI. No production account or record is needed.

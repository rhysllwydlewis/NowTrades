# Staff notification centre: staging acceptance

The admin header is a staff work surface. The personal notification page on the same account is a separate inbox. Current staff alerts have category `admin`; the historical, untagged staff ticket shape is recognised only by the exact ticket type and staff ticket destination. Other unclassified/personal support notifications remain personal.

Outstanding tickets and new contact enquiries are live queue summaries. Opening a queue takes the admin to the underlying work. Marking stored alerts read, including “Mark all read”, must not clear those summaries. They disappear when the underlying work is resolved. If either queue is unavailable, the endpoint reports an error instead of returning a fictitious zero.

## Repeatable checks

Run `node --test scripts/neon-adapter/admin-bell-acceptance.test.js` in the disposable PostgreSQL/Chromium backend job. The guard requires the local test environment and loopback acceptance database. No customer records, outbound messages, external service or production credentials are used.

- Page through 138 items containing tied timestamps, historical tickets and two live work queues. The maximum public page size must still return a full page after both queues have displaced older stored rows.
- Read, dismiss and bulk-read staff and personal items independently. Resolving the underlying work removes queue summaries from the unread filter.
- Check ticket, ticket reply, batch and review-report events against the actual service and review route. Staff payloads stay off the personal realtime notification channel.
- Exercise the actual header script with the dashboard stylesheets at 320, 390, 768 and 1440 pixels wide, and rotate to 844 × 390 with the panel open. Keep the footer reachable while the list scrolls. Verify keyboard paging, failed/read-all acknowledgements, and navigation to the work queue. The bell announces its unread count (or unavailable); once only live queues remain the read-all control is disabled. Closing with Escape restores focus. A confirmed staff sign-out clears old staff content across tabs, even if a previous list request finishes later.

This fixture renders the actual navbar, not the entire dashboard or the hosted site. Hosted deployment and hosted CI evidence are tracked separately.

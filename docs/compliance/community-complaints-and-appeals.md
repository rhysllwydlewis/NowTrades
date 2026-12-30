# Community complaints and appeals (draft)

**Date:** 30 December 2026 · **Owner:** to be assigned

> **Status: draft for operator and legal review. Not legal advice, and not
> approved.** NowTrades has not been reviewed or approved by any regulator.
> Primary regulatory sources (ofcom.org.uk, ico.org.uk) could not be reached
> from the environment in which this draft was written and must be checked
> before it is relied upon. Statements about what the software does are
> verifiable against this repository.

## 1. Routes in

| Situation                             | Route                                                               | Implementation                            |
| ------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------- |
| Content breaks the guidelines         | Report button on every post                                         | `POST /api/v1/community/posts/:id/report` |
| An account is running a spam campaign | Bulk account report                                                 | `POST /api/v1/community/reports/bulk`     |
| Content may be illegal                | The report flow, plus the platform's existing illegal-content route | `/legal`                                  |
| A moderation decision seems wrong     | Signed-in appeal form or support contact                                     | `/community/help#appeals`                 |
| Something else                        | Existing support channels                                           | `/support`, `/contact`                    |

The public illegal-content and support contact routes do not require an account.
Verified members use the form and recent case history at `/community/help#appeals`.
The public support form remains available without a login, including for an older
notice not linked to a verifiable decision or for a decision that needs manual
handling. Sending a support enquiry does not itself create an appeal record.

## 2. Handling a linked decision

1. A member chooses their moderation notice and explains the appeal (20–1,500
   characters). Staff restriction notices and linked content actions (hide,
   remove, quarantine, archive or lock) can be handled in-app.
   Submitting again must not create a second case for the same notice.
2. A senior moderator opens the case in Community centre → Appeals. Open cases
   come first, oldest first. The review shows the member's message and public
   decision notice, the original actor, and the current record. A person cannot
   resolve a decision they made or an appeal on their own account.
3. **Uphold** records a reason without changing the subject. **Overturn** never
   republishes a post. For a linked content decision the normal moderation
   route must correct the item first; the server rechecks the actual state.
   A reviewer can explicitly lift the exact staff-imposed restriction in this
   form. Other restrictions, including member-imposed mutes, are untouched.
4. The decision, any explicit lift, the member's in-app notification and the
   moderator audit record commit together. The member can read their decision
   and the written reason in the appeal history without relying on the bell.
   The general staff audit identifies the case, reviewer, outcome and remedy;
   it does not duplicate the member's message or the written reason.
5. Older unlinked cases, redactions, spam marks and records that cannot be
   verified require manual handling. Republishing a spam-marked item does not
   itself reverse its ranking penalty. Never reconstruct redacted content. A successful appeal of
   one decision does not remove later or unrelated restrictions.

## 3. Reporter feedback

Reporters are told the outcome of their report: either that action was taken, or
that the content was reviewed and found not to break the guidelines. Reporters
are not told which specific sanction was applied to another member.

## 4. Operator actions required

1. Set and publish target response times for reports and appeals.
2. Decide the escalation route beyond senior moderator (a named individual).
3. Decide whether appeal outcomes are reportable in transparency records, and in
   what form.
4. Confirm the wording members see on `/community/help#appeals`.
5. Assign a support-inbox owner to identify appeal requests, verify the member
   and decision, and log the request and outcome. Staff an independent senior
   reviewer and decide the escalation route when one is unavailable.
6. Rehearse the manual path for older or unlinked cases, deleted records and
   decisions not supported by the in-app form. The software does not establish
   that the support inbox or an independent reviewer is staffed.

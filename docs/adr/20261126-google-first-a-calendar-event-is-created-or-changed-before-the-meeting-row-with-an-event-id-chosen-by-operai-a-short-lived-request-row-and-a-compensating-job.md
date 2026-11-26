# 20261126 — Google first: a calendar event is created or changed before the meeting row, with an event id chosen by Operai, a short-lived request row and a compensating job

**Date:** 2026-11-26  
**Status:** Proposed — specs/20261126-meeting-scheduling plan.md § Atomicity of create and change and risk R4, ADR candidate C7; the owner accepts it.  
**Deciders:** The architect proposed it in the plan; the owner decides.  
**Project:** Operai  
**Relates to:** [ADR 20261110-caller-chosen-ids-replace-cross-service-transactions](20261110-caller-chosen-ids-replace-cross-service-transactions.md) (this applies it to a provider outside the suite), [ADR 20261104-durable-job-runner-work-queued-state-derived](20261104-durable-job-runner-work-queued-state-derived.md), [ADR 20261126-periodic-duties-of-meetings-api-are-self-rescheduling-singleton-jobs-of-the-durable-runner-and-reminders-are-one-shot-jobs-re-derived-when-they-run](20261126-periodic-duties-of-meetings-api-are-self-rescheduling-singleton-jobs-of-the-durable-runner-and-reminders-are-one-shot-jobs-re-derived-when-they-run.md), [ADR 20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite](20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite.md)

---

## Context

Scheduling a meeting makes two things that cannot share a transaction: a Google Calendar event (which sends real invitations) and a
meeting row in Postgres. The spec requires that a meeting is never created without its event and that a failed Google call changes nothing
(AC-1.5, AC-4.2), and that a change is atomic with respect to the creator's view (N1). A crash, a timeout or a lost response may leave one
of the two without the other. Invitations cannot be unsent, so the order and the repair matter.

## Decision

We decided that **Google is called first and the database second, with the event id chosen by Operai**, that **a short-lived
`schedule_request` row carries the idempotency key**, and that **a recovery job deletes an event that no meeting row ever claimed**.

1. **Order.** Create: validate and verify (host and origin task as the caller, participants' addresses from the directory), then Google
   `events.insert`, then one transaction that creates the meeting and everything that hangs on it. Change: Google `events.patch`, then one
   transaction. Cancel and delete of a scheduled draft whose planned end is in the future: Google `events.delete` first (404/410 is success);
   any other failure changes nothing. No hidden "pending" meeting row ever exists.
2. **The event id is chosen by Operai**, deterministic from the request: `"op" + base32hex(sha256(creatorUserId + ":" + key))[0..40]`
   (Google's lowercase a-v and 0-9 alphabet), and the meeting id is chosen then too. A repeat of the insert with the same id answers 409; the
   caller `get`s the event and continues only if its private `operaiMeetingId` is ours. An insert whose outcome is unknown is resolved by
   one `events.get(id)`, never by guessing.
3. **The request row.** `schedule_request (creatorUserId, idempotencyKey)` is unique, holds the request hash, the chosen ids, the organiser
   address, the validated payload (nulled when done), a lease and a state (`pending` or `done`). `done` answers 200 with the meeting made;
   a different body for the same key is 422 `idempotency_key_reused`; `pending` and leased is 409 `schedule_in_progress` with `Retry-After: 2`.
   Rows older than 24 hours are deleted on insert; the payload (participant addresses) never outlives that.
4. **The compensating job.** `schedule_recovery`, queued in the claim transaction and due in three minutes: if the request is still
   `pending` after its lease, it `events.get`s as the organiser; an event with no meeting is deleted with `sendUpdates=all`, then the request
   is deleted. A transient failure retries (three attempts), then fails loudly (`[calendar] orphan event NOT removed`): an operator alert.
   The route itself makes one `events.delete` if the final transaction fails, and the job repeats it if that failed too.
5. **A change that landed in Google but not in the database converges the other way.** The event already holds the new values, so the next
   sync (newer `updated`) applies them to the meeting. A cancellation that landed likewise cancels the meeting on the next sync. A Google-side
   change not yet synced answers 412 on the patch, mapped to 409 `calendar_changed`.
6. **The UI's Idempotency-Key lifecycle** (meetings-ui, the schedule form): one key per form life. It is **reused** on retry, on an
   identical body and on a double click; a **new key** is made when the body changed after a definite failure (422, 502, 503); it is **kept**
   after no response and after 409 `schedule_in_progress`; it is **dropped** on `idempotency_key_reused`.
7. **Residual, accepted.** In the window of a crash between the insert and the compensation, invitees may receive an invitation followed
   by a cancellation (plan R4). It is bounded to minutes and reported loudly if the cleanup fails.

## Related decisions of the implementation that bind later calendar work

- **Every Google call goes through a session.** Routes use `getCalendarAccess().forRequest(c)` (the subject is the verified JWT's email);
  jobs use `forOrganiser(<row>.organiserEmail)`, exactly that form. No call takes an address to act as; a static test bans any other path
  and any other importer of the Google client. A route must catch `CalendarRateLimitedError` and answer 429 with `Retry-After`.
- **Rate windows live inside the session, not in the routes**: availability 20 and Calendar-page reads 30 per minute per caller (in-process
  sliding windows, a restart only loosens them), at most 5 Google calls in flight per subject, a job's organiser session has no window. A
  route cannot forget one.
- **The Calendar page's read is its own client method** (`listWindow`, fixed parameters and field mask), never a mode of the sync's
  `listEvents`, so the sync's masks and the window's cannot be mixed.
- **The availability window is whole days, each bound read as midnight in its own offset.** `from` and `to` must be local midnight with an
  explicit offset (`Z` is midnight UTC), `to > from`, at most 50 hours; the request carries no time zone, so an ambiguous local time is
  refused (422) rather than guessed. Inactive user ids are a 422 on `userIds.<i>`; a colleague outside the allowed domains or one Google
  could not answer is `unknown`, never shown as free.
- **A change seen in Google applies by an ordering guard**: only a newer `updated` applies; a change of time or title bumps
  `scheduleVersion` and sends a `changed` notice, an answer alone does neither; an event made recurring in Google is detached and no longer
  followed.

## Failure shape

**Two stores that cannot commit together, written in the order that leaves the worse inconsistency.** When one side effect cannot be
undone (an email sent, an invitation delivered) and the other can, writing the undoable one first leaves a record with no real thing, or the
real thing with no record that anyone can find, depending on where it dies. A second, closely related failure is a retry that makes a
second thing because the first attempt's outcome was unknown, or a request that cannot tell "I never sent it" from "I sent it and lost the
answer".

Mirror positions. **Create vs change vs delete:** the same order applies to each; a delete done on the provider first and lost before the
database means the next sync, not the user, repairs it. **Retry vs resume:** identity chosen by the caller before the call is what makes a
repeat safe; the id must be a function of the request, not generated per attempt. **Writer vs follower:** a write that landed but was not
recorded must be seen by the follower (sync) and applied, not fought. **Client vs server:** the key's lifecycle in the UI is part of the
mechanism: a new key for the same intent defeats it, the same key for a changed intent turns an edit into an error. Recognise the shape in any
feature that calls an outside provider and then writes the suite's own record (a payment, a document, an email): ask what exists if the
process dies after each step, who will find it, and whether the retry is safe.

## Rejected

- **Database first, with a provisional meeting row** (`draft`, flagged "creating"). Every list, host panel, My meetings, hours lookup and
  system route would need a filter; one missed filter shows a meeting with no event. The request row is the only thing allowed to be
  provisional, and nothing reads it but the scheduling route and its job.
- **A generated event id per attempt (the provider's id).** A lost response then leaves an event nobody can find; the caller-chosen id is
  what lets `get` answer "did it land?".
- **No request row, idempotency by event id alone.** The id cannot detect a changed body under a reused key, nor carry the payload for the
  job; and a second tab's concurrent request could not be told "in progress".
- **A distributed transaction or a two-phase protocol with Google.** Not available; see ADR 20261110, which replaces such transactions with
  caller-chosen ids and idempotent calls.
- **Cleaning orphans by a sweep of Google calendars.** It would read calendars beyond the organiser's request (ADR C1's subject rule) and
  write state by time (rule 5); the job knows exactly which event and organiser to look at.

## Consequences

**Positive:**
- AC-1.5 and AC-4.2 hold without a filter on every read path; a failed Google call leaves nothing.
- A retry, a double click and a crash between the steps converge on one event and one meeting.

**Negative / trade-offs:**
- A second table (`schedule_request`), a job kind (`schedule_recovery`), and the extra `events.get` calls on uncertain outcomes.
- A create takes a Google round trip before the user sees the meeting; the failures are mapped to the four closed answers
  (`calendar_unavailable`, `calendar_refused`, `calendar_not_available`, 409/412 `calendar_changed` or `stale`).

**Risks:**
- The residual of item 7. Mitigation: loud log and an operator alert when the compensation fails; the chosen id means the event can still be
  found by hand.
- A Google outage during recovery leaves an event for up to three attempts; it is bounded and visible.
- The schedule routes and the `schedule_recovery` handler are stubs at the base commit of this ADR (19e727c8); they are built by T16 to T20
  from the plan, and the UI key lifecycle by T44 (the implementation notes record it; this ADR is where it is fixed).

---

*Specs: specs/20261126-meeting-scheduling (plan § Atomicity of create and change; AC-1.4 to AC-1.6, AC-4.1 to AC-4.4; risk R4). Proposed; review and amend before accepting.*

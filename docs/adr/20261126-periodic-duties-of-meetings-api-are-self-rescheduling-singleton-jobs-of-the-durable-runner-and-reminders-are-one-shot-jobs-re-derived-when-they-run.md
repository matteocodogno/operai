# 20261126 — The periodic duties of meetings-api are self-rescheduling singleton jobs of the durable runner, and reminders are one-shot jobs that re-derive whether they are still due when they run

**Date:** 2026-11-26  
**Status:** Proposed — specs/20261126-meeting-scheduling plan.md § Architecture and § Sync from Google, ADR candidate C4; the owner accepts it.  
**Deciders:** The architect proposed it in the plan; the owner decides. Spec Constraint D4 (no new service) binds it.  
**Project:** Operai  
**Relates to:** [ADR 20261104-durable-job-runner-work-queued-state-derived](20261104-durable-job-runner-work-queued-state-derived.md) (this **extends its rule 5**), [ADR 20261118-assignment-reminders-in-process-scheduler-claimed-by-cas](20261118-assignment-reminders-in-process-scheduler-claimed-by-cas.md) (this answers its "a second service needs a scheduled action"), [ADR 20260714-invitation-lifecycle-derived-expiry-state](20260714-invitation-lifecycle-derived-expiry-state.md), [ADR 20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite](20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite.md)

---

## Context

Calendar scheduling adds duties that must happen with no request to trigger them: keeping each organiser's Google watch channel alive
(hourly), re-reading every followed calendar in case a push was missed (every 20 minutes, so a change is seen within the hour, AC-5.7),
checking whether a meeting's creator has been deactivated (every 20 minutes, AC-10.1), and reminding a creator at the planned start and 15
minutes after the planned end (AC-9.1, AC-9.2). Rule 5 of the durable-runner ADR says the runner executes work somebody asked for and
"never scans for expired, stale or overdue things to change their state". A naive reading forbids all of the above; a naive escape is a
second scheduler beside the runner. Spec D4 forbids a new service or a Railway cron, and meetings-api runs as a single replica that may
also have a second process during a deploy.

## Decision

We decided that **every periodic duty is an ordinary `meeting_job` row that puts itself back in the queue**, and that **a reminder is a
one-shot job requested by the scheduling change, which re-derives whether it is still due when it runs**.

1. **Singleton kinds.** `calendar_channels` (every 60 min), `calendar_reconcile` and `calendar_deactivation` (every 20 min)
   (`jobs/singletons.ts`). **At most one live row per kind**, a fact of the database: a partial unique index on `(kind)` where the state is
   `queued` or `running`. Two processes or two boots cannot both hold one.
2. **The job is its own successor.** `singletonHandler(kind, work)` runs the work, then in the transaction that re-checks the claim
   (`ctx.commit`) puts the **same row** back to `queued` with `runAfter` one interval away (after a failure: 5 minutes, never beyond the
   interval). A singleton never ends `done` or `failed` by its own handler; a failure of the work is logged as a closed code, never its
   message, and does not stop the cycle.
3. **Attempts are monotonic; the budget is per cycle.** `attempts` never goes back, because the runner's compare-and-set is on (job id,
   attempts, running) and a requeued row claimed at once must not match the previous claim's late "done". What each requeue refreshes is
   `maxAttempts = attempts + 3`, so crashes in one cycle are not charged to the next. The runner logs one "stale result discarded" per
   cycle; that line is the normal end of a singleton run.
4. **Wake-up.** `wakeSingleton(kind)` makes a queued job due now and notifies the worker; on a running job it only leaves a mark
   (`runAfter` later than the run's start), which the requeue reads and turns into an immediate next run. No wake-up is lost and none
   starts a second job. Scheduling and cancelling wake `calendar_channels`.
5. **Boot.** `startSingletons` creates the missing rows, only with `MEETINGS_CALENDAR=on`; with it off, no scheduling job is ever enqueued.
6. **Reminders are one-shot and re-derived.** `enqueueReminders(tx, meeting)` writes two `meeting_reminder` jobs inside the scheduling
   (and every planned-time-change) transaction, with `runAfter` = planned start and planned end + 15 min and `attemptId =
   "<start|end>:<plannedStart ISO>"`. Nothing is written by time. When a job runs it re-derives whether the reminder is still due (meeting
   exists, draft, scheduled, not cancelled, current planned start equal to the token's); a superseded job is a no-op, so a reschedule
   needs no search-and-delete. notify-api's repeat protection carries `meeting-reminder:<meetingId>:<kind>:<plannedStart epoch>`.
7. **The rule 5 boundary, restated.** A singleton is a **deliberate repetition of work somebody asked for** ("keep the channels right",
   "apply what Google said", "cancel a departed person's meetings") that **derives its targets from the rows each time** and **writes no
   lifecycle state because time passed**. What a user sees as expired, stale or overdue stays derived on read.

## Failure shape

**Time making something true that no one asked for.** A background process that sweeps for "old" rows and changes their state turns the
clock into an author: the state then depends on whether the sweeper ran, on which replica, and how often, and two sweepers can act twice. The
mirror failure is the opposite: a duty that needs to run with no trigger (renewing a lease, noticing an external change, a reminder) and
has no owner, so it silently stops when its one process restarts, or exists twice after a deploy.

Mirror positions. **Do vs show:** an action toward the outside world on a schedule belongs in the queue; a comparison that decides what a
reader sees belongs in the read path. **Schedule vs cancel:** a timer created for a future event must stay harmless when the event moves
or disappears, so it carries a token and re-checks it on firing instead of relying on someone deleting it. **Start vs restart:** "one live
instance" must be held by the database, not by a variable in a process, and a requeue must neither lose a wake-up nor let a previous
claim's late result settle the next cycle. Recognise the shape in any new "every N minutes" or "at time T" feature: ask what happens on
two replicas, after a crash mid-run, when the thing it was set for changes, and whether it writes state only because time passed.

## Rejected

- **A cron or a second worker service on Railway.** Spec D4 (no new service) and rule 5 of the runner's ADR.
- **An in-process timer per duty (ADR 20261118-assignment-reminders' tick).** It works for a service that has no queue; meetings-api has a
  durable one, with leases and crash recovery, and a timer would be a second mechanism with its own claim logic.
- **A sweeper that finds due reminders and marks them.** It writes lifecycle state by time (rule 5).
- **A job per reminder that is deleted or edited when the meeting moves.** Finding and removing the old jobs is a second source of truth;
  a token compared on firing needs none.
- **A singleton that ends `done` and is re-created by the next boot or by a neighbour.** A crash between the two would leave the duty
  with no owner until the next deploy.
- **Resetting `attempts` on requeue.** It would let a stale claim's late result match the new cycle.

## Consequences

**Positive:**
- No new service, no new scheduler; crashes and second processes are handled by the runner's leases and the unique index.
- A reminder due while the service was down is sent when it comes back.
- Rule 5 stays intact: no state is written merely because time passed.

**Negative / trade-offs:**
- A singleton never reaches a final state, so "failed" rows do not exist for it; health is read from `lastErrorCode` and logs.
- A change is seen only on the next push or cycle; there is no `pg_notify` for the sync, which starts within about 33 s.
- Singleton handlers are tested with an injected clock; each cycle logs one expected "stale result discarded" warning.

**Risks:**
- The row's single point of life is the database: a manually deleted row stops the duty until the next boot (`startSingletons`).
- Handlers must be idempotent and re-derive their targets, or a repeat would double an effect.
- At the base commit of this ADR (19e727c8) the handlers of `calendar_sync`, `calendar_reconcile`, `calendar_deactivation` and `schedule_recovery` are still stubs; the singleton helper, `calendar_channels`, and the reminder enqueue are in place.

---

*Specs: specs/20261126-meeting-scheduling (plan § Architecture, § Sync from Google, § Reminders; AC-5.7, AC-9.1 to AC-9.4, AC-10.1). Proposed; review and amend before accepting.*

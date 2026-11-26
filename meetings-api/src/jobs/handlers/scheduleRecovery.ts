import { getCalendarAccess } from "../../calendar/access";
import { CalendarError, type CalendarEvent } from "../../calendar/calendarClient";
import { RECOVERY_MAX_ATTEMPTS, SCHEDULE_LEASE_MS, deleteRequest, releaseRequest, renewRequest } from "../../calendar/scheduleRequests";
import { db as defaultDb } from "../../lib/db";
import { PermanentJobError, TransientJobError, enqueueJob, type JobContext, type JobHandler } from "../runner";

/**
 * `schedule_recovery` (specs/20261126-meeting-scheduling T17, T69; plan.md § Atomicity of create and change, step 5 and § Amendments
 * during implementation, 5; AC-1.5, AC-1.6, AC-7.1; ADR candidate C7): the compensation of a create OR an Add to calendar that may have
 * left an event in Google and nothing committed in the database.
 *
 * T16/T18 write a `schedule_request` BEFORE they ask Google and arm this job 3 minutes later (`attemptId` = the request's id, no
 * meeting on the job: a create's does not exist yet). Two questions, and only these decide anything (nothing is decided from the
 * request's `meetingId`, which is the real meeting for an Add to calendar):
 *
 *   COMMITTED  a `calendar_event` row with the request's `googleEventId` exists (the commit transaction of both paths writes it)
 *   OURS       the event's `extendedProperties.private.operaiRequestId` is the request's id (both paths write it on insert)
 * The job runs only for a request that is still `pending`; a finished create drops the job in its own
 * transaction. What it does, in this order:
 *
 *   1. the request is gone or `done`: nothing to do (the create finished, or an earlier run removed the event and the row).
 *   2. TAKE THE LEASE by compare-and-set (`state = pending` AND `leaseUntil` null or past, set a fresh lease). Another request may have
 *      resumed this create and be about to commit; if its lease is live the job leaves everything alone and asks to be run again after
 *      that lease (a new job, not a retry, so the wait does not spend one of the 3 attempts). Every later write on the row is a
 *      compare-and-set on the lease value written here, so a request that takes over cannot lose its event to a stale job.
 *   3. COMMITTED: the event is a meeting's. NO Google call; the request goes. (A meeting's other `calendar_event`, with another event id,
 *      is never looked at: a concurrent second key's orphan for the same meeting is still removed.)
 *   4. `events.get` as the stored organiser (`forOrganiser(<row>.organiserEmail)`, never an address from anywhere else):
 *        404 / 410 or `cancelled`  nothing is in Google: the request goes
 *        not ours (no `operaiRequestId`, or another request's)
 *                                  never deleted: a recovery that removes somebody's real invitation is worse than the orphan. The
 *                                  id is deterministic, so this means a burnt key; the request goes
 *        ours and live             `events.delete(sendUpdates=all)`, then the request goes (the people it was sent to are told it is off)
 *   5. a transient failure releases the lease (the request stays `pending`, so the user's own retry may still resume and adopt the
 *      event) and is retried by the runner; after the last attempt the closed line `[calendar] orphan event NOT removed` is logged,
 *      once, for an operator (R4). A failure no retry can mend (the account is not available, Google refuses) fails at once, with the
 *      same line.
 *
 * Nothing here logs an address, a title or Google's text; the give-up line carries the request id and nothing else (OWASP F2).
 */

/** The one line an operator alerts on: the event of a failed create could not be taken back. No identifiers (R4). */
export const ORPHAN_NOT_REMOVED = "[calendar] orphan event NOT removed";

/** The give-up line: the closed code plus the request id, so an operator can find the pending row (OWASP F2). Never an address, title or Google text. */
export const orphanNotRemovedLine = (requestId: string): string => `${ORPHAN_NOT_REMOVED} request=${requestId}`;

export interface ScheduleRecoveryDeps {
  readonly db?: typeof defaultDb;
  readonly now?: () => Date;
}

/** Anything a session throws that is not a closed `CalendarError` is a transient failure. */
const asCalendarError = (error: unknown): CalendarError => (error instanceof CalendarError ? error : new CalendarError("unavailable"));

export function createScheduleRecovery(deps: ScheduleRecoveryDeps = {}): JobHandler {
  const db = deps.db ?? defaultDb;
  const now = deps.now ?? (() => new Date());

  /**
   * Another request holds the lease: run again just after it, as a new job. The job that is running is not retried (that would spend
   * an attempt), and one already waiting for this request (a resumed claim arms its own) is enough.
   */
  async function runAgainAfter(ctx: JobContext, requestId: string, leaseUntil: Date | null, at: Date): Promise<void> {
    const runAfter = new Date(Math.max(leaseUntil?.getTime() ?? 0, at.getTime()) + 1_000);
    await ctx.commit(async (tx) => {
      const waiting = await tx.meetingJob.count({ where: { kind: "schedule_recovery", attemptId: requestId, state: "queued" } });
      if (waiting > 0) return;
      await enqueueJob(tx, { kind: "schedule_recovery", attemptId: requestId, maxAttempts: RECOVERY_MAX_ATTEMPTS, runAfter });
    });
  }

  return async (ctx) => {
    const requestId = ctx.job.attemptId;
    if (!requestId) throw new PermanentJobError("bad_recovery_job");

    // 1 + 2. Take the lease; if that fails, find out why.
    const at = now();
    let lease: Date | null = new Date(at.getTime() + SCHEDULE_LEASE_MS);
    const taken = await db.scheduleRequest.updateMany({
      where: { id: requestId, state: "pending", OR: [{ leaseUntil: null }, { leaseUntil: { lte: at } }] },
      data: { leaseUntil: lease },
    });
    if (taken.count !== 1) {
      const row = await db.scheduleRequest.findUnique({ where: { id: requestId }, select: { state: true, leaseUntil: true } });
      if (!row || row.state !== "pending") return;
      await runAgainAfter(ctx, requestId, row.leaseUntil, at);
      return;
    }

    // From here the request is ours until `lease` (renewed before the delete). Whatever goes wrong, hand it back.
    let closedLineLogged = false;
    const closeOver = (): void => {
      if (closedLineLogged) return;
      closedLineLogged = true;
      console.error(orphanNotRemovedLine(requestId));
    };
    /** A Google failure: release the lease, then retry (transient) or fail at once (not available / refused). */
    const failed = async (error: CalendarError): Promise<never> => {
      if (lease !== null) await releaseRequest(requestId, lease).catch(() => {});
      if (error.code === "unavailable") {
        if (ctx.attempt >= ctx.job.maxAttempts) closeOver();
        throw new TransientJobError("calendar_unavailable");
      }
      closeOver();
      throw new PermanentJobError(error.code === "not_available" ? "calendar_not_available" : "calendar_refused");
    };

    try {
      // The row as it is now: a resumed claim may have changed the organiser's address, never the ids.
      const row = await db.scheduleRequest.findUnique({ where: { id: requestId } });
      if (!row) return;

      // 3. Committed: the event belongs to a meeting. No Google call.
      const committed = await db.calendarEvent.findUnique({ where: { googleEventId: row.googleEventId }, select: { meetingId: true } });
      if (committed) {
        await deleteRequest(row.id, lease);
        lease = null;
        return;
      }

      // 4. What is in Google, as the person who made it.
      const session = getCalendarAccess().forOrganiser(row.organiserEmail);
      let event: CalendarEvent;
      try {
        event = await session.getEvent(row.googleEventId);
      } catch (error) {
        const e = asCalendarError(error);
        if (e.isGone) {
          await deleteRequest(row.id, lease);
          lease = null;
          return;
        }
        return await failed(e);
      }

      if (event.status === "cancelled") {
        await deleteRequest(row.id, lease);
        lease = null;
        return;
      }
      if (event.extendedProperties?.private?.["operaiRequestId"] !== row.id) {
        // Not what this request made. Never delete it; the key is burnt, the request has nothing left to protect.
        console.warn("[calendar] schedule recovery found an event that is not its own; left alone");
        await deleteRequest(row.id, lease);
        lease = null;
        return;
      }

      // Ours, live, and not committed: take it back. First make sure the claim is still this job's, and that the job's own claim is.
      const renewed = await renewRequest(row.id, lease, now());
      if (renewed === null) {
        lease = null; // a request took over: it owns the event now
        return;
      }
      lease = renewed;
      if (ctx.signal.aborted) throw new TransientJobError("lease_lost");
      try {
        await session.deleteEvent(row.googleEventId, "all");
      } catch (error) {
        const e = asCalendarError(error);
        if (!e.isGone) return await failed(e);
      }
      await deleteRequest(row.id, lease);
      lease = null;
    } catch (error) {
      // A database error, an abort: nothing was proven, so give the lease back and let the runner retry.
      if (lease !== null) await releaseRequest(requestId, lease).catch(() => {});
      if (ctx.attempt >= ctx.job.maxAttempts) closeOver();
      throw error;
    }
  };
}

export const scheduleRecovery: JobHandler = createScheduleRecovery();

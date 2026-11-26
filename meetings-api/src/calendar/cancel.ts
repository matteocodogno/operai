/**
 * Cancelling a scheduled meeting, and cancelling its event before the meeting is deleted (specs/20261126-meeting-scheduling plan.md
 * § Atomicity of create and change → Cancel; AC-4.3, AC-4.4, AC-4.7, AC-6.5, AC-6.6, AC-9.3, A3, A8, D14). Two entry points over one
 * sequence:
 *
 *   `cancelMeeting`            `POST /meetings/{id}/cancel`: the event goes, then the meeting becomes `cancelled`.
 *   `cancelEventForDeletion`   the scheduled branch of `DELETE /meetings/{id}` (the creator's and the `meeting:erase` holder's, A8):
 *                              the event goes first; the caller deletes the meeting only if this returned.
 *
 * The sequence (cancel; delete stops after step 4):
 *
 *   1. what the meeting is now: `cancelled` 409 `already_cancelled`, not a `draft` 409 `not_draft`, no event 409 `not_scheduled`
 *   2. Google is asked only for a meeting whose planned END is still ahead. A past one is cancelled (or deleted) in Operai alone and its
 *      event is left as it is (AC-4.4: "left as it is"): nobody is mailed a cancellation of a meeting that took place
 *   3. the write lease on the `calendar_event` (the PATCH route's compare-and-set, one statement): a change in flight, or another
 *      cancel, holds the event, so this one is refused (503, nothing happened) instead of racing it; the sync skips a leased meeting, so
 *      it never applies this cancellation as its own half-way
 *   4. Google `events.delete(sendUpdates=all)` as the caller (D14: Google mails the cancellation). 404 / 410 = already gone = success.
 *      Anything else changes nothing and the lease is released: not_available / refused 502 `calendar_refused`, transient or timeout
 *      503 `calendar_unavailable` (A3: the creator tries again; a delete that landed and timed out is a 404 / 410 next time)
 *   5. ONE transaction under the meeting's lock (every cancel transition takes it: `lockMeeting`): the status and the lease are
 *      checked again, then `status=cancelled`, `cancelledAt`, `cancelledVia=creator`, the version + 1 (the schedule state's tag moves),
 *      the lease released, the `cancelled` host notice (until delivered) and the `cancelled` task notice (until delivered)
 *   6. after the commit, best effort: the one awaited host-notice attempt, and the channel wake-up (T24)
 *
 * If step 5 fails after Google cancelled, the meeting is still `draft` and its event is gone: the creator's retry finds 404 / 410 and
 * finishes, and the sync, which sees the cancellation, may get there first (`cancelledVia=google`). Either way nothing is lost; the
 * only residual is the one plan R4 accepts.
 *
 * Nothing here is logged with an id, an address, a title or Google's text: only closed codes.
 */

import { deliverNotices, recordNotice } from "../hosts/notices";
import { wakeSingleton } from "../jobs/singletons";
import { db } from "../lib/db";
import { Prisma } from "../lib/generated/prisma/client";
import { ProblemError, conflict } from "../lib/problem";
import { lockMeeting } from "../meetings/lock";
import { meetingNotFound } from "../meetings/visibility";
import type { CalendarSession } from "./access";
import { WRITE_LEASE_MS } from "./scheduleChange";
import { asCalendarError } from "./scheduleService";
import { calendarEnabled } from "./featureSwitch";
import { recordTaskNotice } from "./taskNotices";

// ─── Answers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const alreadyCancelled = (): ProblemError => conflict("already_cancelled", "This meeting is already cancelled");
const notDraft = (): ProblemError => conflict("not_draft", "This meeting is no longer a draft: its calendar event is not changed any more");
const notScheduled = (): ProblemError => conflict("not_scheduled", "This meeting is not on the calendar");

const calendarRefused = (): ProblemError =>
  new ProblemError({ status: 502, code: "calendar_refused", detail: "The calendar did not accept the cancellation. Nothing was changed" });
const calendarUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "calendar_unavailable", detail: "The calendar cannot be reached right now. Nothing was changed; try again" });
/** A change or another cancel holds the event right now (the lease). Nothing was changed. */
const calendarBusy = (): ProblemError =>
  new ProblemError({
    status: 503,
    code: "calendar_unavailable",
    detail: "Another change to this meeting's calendar event is being made right now. Nothing was changed; try again in a moment",
  });
const notSaved = (): ProblemError =>
  new ProblemError({
    status: 503,
    code: "calendar_unavailable",
    detail: "The event was cancelled in the calendar but the meeting could not be updated here. Try again in a moment",
  });

// ─── What the meeting is ─────────────────────────────────────────────────────────────────────────────────────────────

interface Target {
  readonly creatorUserId: string;
  readonly status: string;
  readonly startsAt: Date;
  readonly plannedEndsAt: Date | null;
  readonly scheduleVersion: number;
  readonly hostApp: string | null;
  readonly hostEntityType: string | null;
  readonly hostEntityId: string | null;
  readonly googleEventId: string;
  readonly organiserEmail: string;
}

/** The meeting's schedule now, or the 409 / 404 that says why it is not one that can be cancelled (the plan's order). */
async function loadTarget(meetingId: string): Promise<Target> {
  const row = await db.meeting.findUnique({
    where: { id: meetingId },
    select: {
      status: true,
      creatorUserId: true,
      startsAt: true,
      plannedEndsAt: true,
      scheduleVersion: true,
      hostApp: true,
      hostEntityType: true,
      hostEntityId: true,
      calendarEvent: { select: { googleEventId: true, organiserEmail: true } },
    },
  });
  if (!row) throw meetingNotFound();
  if (row.status === "cancelled") throw alreadyCancelled();
  if (row.status !== "draft") throw notDraft();
  if (!row.calendarEvent) throw notScheduled();
  const { calendarEvent, ...rest } = row;
  return { ...rest, ...calendarEvent };
}

/** Is the meeting's planned end still ahead? Only then does Google hear of it (AC-4.4). A missing end reads as the start. */
const endsInTheFuture = (target: Pick<Target, "startsAt" | "plannedEndsAt">, at: Date): boolean =>
  (target.plannedEndsAt ?? target.startsAt).getTime() > at.getTime();

// ─── The lease (the PATCH route's, taken the same way) ───────────────────────────────────────────────────────────────

/** A `timestamp(3)` (UTC) value from an instant, independent of the session's time zone. */
const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * ONE statement: the meeting is still a `draft` at the version that was read, and no other writer holds the event (no lease, or an
 * expired one). `false`: somebody changed, cancelled or is changing it since.
 */
async function claimLease(meetingId: string, version: number, at: Date, lease: Date): Promise<boolean> {
  const rows = await db.$executeRaw`
    UPDATE "calendar_event" ce SET "writeLeaseUntil" = ${ts(lease)}
    FROM "meeting" m
    WHERE ce."meetingId" = ${meetingId} AND m."id" = ce."meetingId"
      AND m."scheduleVersion" = ${version} AND m."status" = 'draft'
      AND (ce."writeLeaseUntil" IS NULL OR ce."writeLeaseUntil" < ${ts(at)})`;
  return rows === 1;
}

/** Gives the event back. Only this holder's own lease: one taken over meanwhile is left alone. Never throws (the lease expires by itself). */
async function releaseLease(meetingId: string, lease: Date): Promise<void> {
  try {
    await db.calendarEvent.updateMany({ where: { meetingId, writeLeaseUntil: lease }, data: { writeLeaseUntil: null } });
  } catch {
    console.warn("[calendar] could not release a write lease, it expires by itself");
  }
}

/** The lease is not this cancel's any more (it outlived it): another writer has been at the event. Nothing was written. */
class LeaseLost extends Error {
  constructor() {
    super("cancel lease lost");
    this.name = "LeaseLost";
  }
}

/**
 * Takes the write lease or says why not. A refused claim is read again: the meeting may have been cancelled, left `draft` or lost its
 * event since it was read (the plan's 409s), and only a meeting that is still a plain scheduled draft means "somebody holds it" (503).
 */
async function takeLease(meetingId: string, target: Target, at: Date): Promise<Date> {
  const lease = new Date(at.getTime() + WRITE_LEASE_MS);
  if (await claimLease(meetingId, target.scheduleVersion, at, lease)) return lease;
  await loadTarget(meetingId);
  throw calendarBusy();
}

// ─── Google ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `events.delete(sendUpdates=all)` as the session's subject. The event lives on the calendar of the person who organised it, so a
 * session of anyone else is refused BEFORE any call: a 404 from another calendar would read as "already gone" and cancel a meeting
 * whose invitation is still out there.
 */
async function deleteEvent(session: CalendarSession, target: Pick<Target, "googleEventId" | "organiserEmail">): Promise<void> {
  if (!session.inDomain || session.email !== target.organiserEmail) throw calendarRefused();
  try {
    await session.deleteEvent(target.googleEventId, "all");
  } catch (error) {
    const e = asCalendarError(error);
    if (e.isGone) return;
    if (e.code === "not_available" || e.code === "refused" || e.code === "changed") throw calendarRefused();
    throw calendarUnavailable();
  }
}

// ─── Cancel ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CancelMeetingInput {
  /** The meeting of the route. The route has already opened it for the caller and applied creator control (404, 403 `creator_only` / `frozen`). */
  readonly meetingId: string;
  /** `getCalendarAccess().forRequest(c)`: the organiser is the verified JWT email, nobody else. */
  readonly session: CalendarSession;
  readonly now?: () => Date;
}

interface Committed {
  readonly noticeId: string | null;
}

async function commitCancel(meetingId: string, target: Target, lease: Date, at: Date): Promise<Committed> {
  return db.$transaction(async (tx) => {
    await lockMeeting(tx, meetingId);
    const current = await tx.meeting.findUniqueOrThrow({
      where: { id: meetingId },
      select: {
        status: true,
        scheduleVersion: true,
        creatorUserId: true,
        startsAt: true,
        calendarEvent: { select: { googleEventId: true, writeLeaseUntil: true } },
      },
    });
    // Somebody else got there while Google was asked (the sync, a deactivation): said as it is. The event is gone either way.
    if (current.status === "cancelled") throw alreadyCancelled();
    if (current.status !== "draft") throw notDraft();
    const holder = current.calendarEvent;
    if (
      !holder ||
      holder.googleEventId !== target.googleEventId ||
      holder.writeLeaseUntil?.getTime() !== lease.getTime() ||
      current.scheduleVersion !== target.scheduleVersion
    ) {
      throw new LeaseLost();
    }

    await tx.meeting.update({
      where: { id: meetingId },
      data: { status: "cancelled", cancelledAt: at, cancelledVia: "creator", scheduleVersion: { increment: 1 } },
    });
    await tx.calendarEvent.update({ where: { meetingId }, data: { writeLeaseUntil: null } });

    // The host keeps its activity and marks it Cancelled (AC-6.5); the task's line shows Cancelled (AC-6.6). Neither carries a title.
    const host =
      target.hostApp !== null && target.hostEntityType !== null && target.hostEntityId !== null
        ? { app: target.hostApp, entityType: target.hostEntityType, entityId: target.hostEntityId }
        : null;
    const noticeId =
      host === null ? null : await recordNotice(tx, { id: meetingId, creatorUserId: current.creatorUserId }, host, { event: "cancelled" }, at);
    await recordTaskNotice(tx, meetingId, { event: "cancelled", plannedStart: current.startsAt }, at);
    return { noticeId };
  });
}

/** Did the cancel commit after all (the answer was lost)? `unknown`: the database cannot be asked either. */
async function probeCancelled(meetingId: string): Promise<"committed" | "absent" | "unknown"> {
  try {
    const row = await db.meeting.findUnique({ where: { id: meetingId }, select: { status: true } });
    return row?.status === "cancelled" ? "committed" : "absent";
  } catch {
    return "unknown";
  }
}

/** Wakes the channel singleton (T24), after a cancel or after a delete of a scheduled meeting; never fails the answer: the change exists whatever happens here. */
export async function wakeChannels(): Promise<void> {
  try {
    await wakeSingleton("calendar_channels");
  } catch {
    console.warn("[calendar] channel wake-up failed after a cancellation");
  }
}

/** `POST /meetings/{id}/cancel`. Resolves when the meeting is `cancelled`; every failure leaves the meeting as it was (A3). */
export async function cancelMeeting(input: CancelMeetingInput): Promise<void> {
  const clock = input.now ?? (() => new Date());
  const { meetingId, session } = input;
  const at = clock();

  const target = await loadTarget(meetingId);
  const lease = await takeLease(meetingId, target, at);

  const askGoogle = endsInTheFuture(target, at);
  try {
    if (askGoogle) await deleteEvent(session, target);
  } catch (error) {
    await releaseLease(meetingId, lease);
    throw error;
  }

  let committed: Committed;
  try {
    committed = await commitCancel(meetingId, target, lease, at);
  } catch (error) {
    if (error instanceof ProblemError) {
      await releaseLease(meetingId, lease);
      throw error;
    }
    await releaseLease(meetingId, lease);
    if (error instanceof LeaseLost) throw askGoogle ? notSaved() : calendarBusy();
    console.error("[calendar] cancel transaction failed");
    // Did it commit after all? Then it is cancelled and its notices are queued (until delivered); only this attempt's are not known.
    if ((await probeCancelled(meetingId)) !== "committed") throw askGoogle ? notSaved() : calendarUnavailable();
    committed = { noticeId: null };
  }

  await deliverNotices([committed.noticeId]);
  await wakeChannels();
}

// ─── Delete ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a delete holds while it goes on: the event's lease. `release` gives it back if the delete does not happen. */
export interface EventHold {
  release(): Promise<void>;
}

export interface CancelForDeletionInput {
  readonly meetingId: string;
  /** The creator's `forRequest(c)`, or for a `meeting:erase` holder `getCalendarAccess().forOrganiser(<row>.organiserEmail)` (A8). */
  readonly session: CalendarSession;
  readonly now?: () => Date;
}

/** The meeting a delete would take Google for: a scheduled `draft` whose planned end is ahead. Anything else makes no Google call (AC-4.4). */
export async function needsEventCancellation(meetingId: string, at: Date = new Date()): Promise<{ readonly organiserEmail: string } | null> {
  const row = await db.meeting.findUnique({
    where: { id: meetingId },
    select: { status: true, startsAt: true, plannedEndsAt: true, calendarEvent: { select: { organiserEmail: true } } },
  });
  if (!row || row.status !== "draft" || !row.calendarEvent || !endsInTheFuture(row, at)) return null;
  return { organiserEmail: row.calendarEvent.organiserEmail };
}

/**
 * The event of a scheduled future draft is cancelled BEFORE anything of the meeting is deleted (AC-4.4, A3, A8). Returns `null` when no
 * Google call is due (the meeting is gone, cancelled, no longer a draft, not scheduled, or its planned end has passed): the caller
 * deletes as it always did. Otherwise the event is gone (or was) and the returned hold keeps the event leased until the caller is done;
 * a failure throws 502 / 503 with nothing cancelled and nothing leased.
 *
 * With the calendar switched off nothing can be asked of Google, and nothing of the task outbox written: a meeting that still has a
 * future event is not deleted (503; it can be, once the calendar is back), rather than orphaning its invitation.
 */
export async function cancelEventForDeletion(input: CancelForDeletionInput): Promise<EventHold | null> {
  const clock = input.now ?? (() => new Date());
  const { meetingId, session } = input;
  const at = clock();

  if ((await needsEventCancellation(meetingId, at)) === null) return null;
  if (!calendarEnabled()) throw calendarUnavailable();

  let target: Target;
  try {
    target = await loadTarget(meetingId);
  } catch (error) {
    // Cancelled, left draft or lost its event between the two reads: no Google call is due any more.
    if (error instanceof ProblemError && error.status === 409) return null;
    throw error;
  }
  if (!endsInTheFuture(target, at)) return null;

  let lease: Date;
  try {
    lease = await takeLease(meetingId, target, at);
  } catch (error) {
    // Cancelled or left `draft` between the reads (the claim was refused and the meeting read again): no Google call is due.
    if (error instanceof ProblemError && error.status === 409) return null;
    throw error;
  }
  try {
    await deleteEvent(session, target);
  } catch (error) {
    await releaseLease(meetingId, lease);
    throw error;
  }
  return { release: () => releaseLease(meetingId, lease) };
}

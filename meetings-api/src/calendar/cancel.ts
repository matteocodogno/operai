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
import type { Prisma } from "../lib/generated/prisma/client";
import type { CancelledVia } from "../lib/generated/prisma/enums";
import { ProblemError, conflict } from "../lib/problem";
import { lockMeeting } from "../meetings/lock";
import { meetingNotFound } from "../meetings/visibility";
import type { CalendarSession } from "./access";
import { asCalendarError } from "./scheduleService";
import { calendarEnabled } from "./featureSwitch";
import { recordTaskNotice } from "./taskNotices";
import { LEASE_HOLDER_SELECT, LeaseLost, WRITE_LEASE_CLEARED, claimWriteLease, holdsWriteLease, releaseWriteLease } from "./writeLease";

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

// ─── The lease (writeLease.ts: the PATCH route's compare-and-set, taken the same way) ───────────────────────────────

/**
 * Takes the write lease or says why not. A refused claim is read again: the meeting may have been cancelled, left `draft` or lost its
 * event since it was read (the plan's 409s), and only a meeting that is still a plain scheduled draft means "somebody holds it" (503).
 */
async function takeLease(meetingId: string, target: Target, at: Date): Promise<Date> {
  const lease = await claimWriteLease(meetingId, target.scheduleVersion, at);
  if (lease !== null) return lease;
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

// ─── The cancel transaction (one definition: the creator's cancel, the sync's Google cancellation, the deactivation pass) ─────────────

/** What a caller says of the cancellation it makes: the transition, who made it, and what the meeting and its host are. */
export interface CancelWrite {
  readonly meetingId: string;
  readonly at: Date;
  readonly status: "cancelled";
  /** Who cancelled: `creator` (this module), `google` (the sync) or `deactivation` (the creator's account was deleted). */
  readonly cancelledVia: CancelledVia;
  /** Give the event's write lease back in the same transaction (the writers that hold one; the sync holds none). */
  readonly clearLease: boolean;
  readonly creatorUserId: string;
  readonly startsAt: Date;
  readonly host: { readonly hostApp: string | null; readonly hostEntityType: string | null; readonly hostEntityId: string | null };
}

/**
 * INSIDE the caller's transaction, after it took the meeting's lock (`lockMeeting`) and decided the meeting may be cancelled:
 * `status=cancelled`, `cancelledAt`, `cancelledVia`, the version + 1 (the schedule state's tag moves), the lease released when the
 * caller held one, the `cancelled` host notice and the `cancelled` task notice. Returns the host notice's id for `deliverNotices`
 * after the commit (`null`: the host takes none). Every caller records the notices with the same inputs, so each is queued until
 * delivered by `recordNotice` / `recordTaskNotice` themselves.
 */
export async function cancelInTransaction(tx: Prisma.TransactionClient, write: CancelWrite): Promise<string | null> {
  const { meetingId, at } = write;
  await tx.meeting.update({
    where: { id: meetingId },
    data: { status: write.status, cancelledAt: at, cancelledVia: write.cancelledVia, scheduleVersion: { increment: 1 } },
  });
  if (write.clearLease) await tx.calendarEvent.update({ where: { meetingId }, data: WRITE_LEASE_CLEARED });

  // The host keeps its activity and marks it Cancelled (AC-6.5); the task's line shows Cancelled (AC-6.6). Neither carries a title.
  const { hostApp, hostEntityType, hostEntityId } = write.host;
  const host = hostApp !== null && hostEntityType !== null && hostEntityId !== null ? { app: hostApp, entityType: hostEntityType, entityId: hostEntityId } : null;
  const noticeId = host === null ? null : await recordNotice(tx, { id: meetingId, creatorUserId: write.creatorUserId }, host, { event: "cancelled" }, at);
  await recordTaskNotice(tx, meetingId, { event: "cancelled", plannedStart: write.startsAt }, at);
  return noticeId;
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
        calendarEvent: { select: LEASE_HOLDER_SELECT },
      },
    });
    // Somebody else got there while Google was asked (the sync, a deactivation): said as it is. The event is gone either way.
    if (current.status === "cancelled") throw alreadyCancelled();
    if (current.status !== "draft") throw notDraft();
    if (!holdsWriteLease(current, { googleEventId: target.googleEventId, lease, scheduleVersion: target.scheduleVersion })) throw new LeaseLost("cancel lease lost");

    const noticeId = await cancelInTransaction(tx, {
      meetingId,
      at,
      status: "cancelled",
      cancelledVia: "creator",
      clearLease: true,
      creatorUserId: current.creatorUserId,
      startsAt: current.startsAt,
      host: target,
    });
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
    await releaseWriteLease(meetingId, lease);
    throw error;
  }

  let committed: Committed;
  try {
    committed = await commitCancel(meetingId, target, lease, at);
  } catch (error) {
    if (error instanceof ProblemError) {
      await releaseWriteLease(meetingId, lease);
      throw error;
    }
    await releaseWriteLease(meetingId, lease);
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
    await releaseWriteLease(meetingId, lease);
    throw error;
  }
  return { release: () => releaseWriteLease(meetingId, lease) };
}

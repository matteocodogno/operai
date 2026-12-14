/**
 * `DELETE /meetings/:id` (specs/20261104-meetings plan.md § API contracts → Meetings; AC-4.6,
 * AC-4.8, AC-5.11, AC-5.12, AC-14.6). Two ways in, both final:
 *
 *   creator   the creator, while their account is active. NEEDS NO CAPABILITY: removing
 *             your own data never depends on a grant (AC-5.8, amendment A4), so this
 *             route is `selfScoped` and works with `meetings:access` withdrawn or `auth` down.
 *   erase     a holder of `meeting:erase` (the erase screen), for ANY meeting, a frozen one
 *             included. The right alone reads nothing: every content route still answers
 *             them 404 (AC-4.8).
 *
 * The order is what keeps the promise "nothing of it remains":
 *   0. a SCHEDULED draft whose planned end is still ahead has its calendar event cancelled first, `sendUpdates=all` (AC-4.4, A3, A8,
 *      D14: Google mails the invitees): as the creator for the creator's path, as the stored organiser for a `meeting:erase` holder's.
 *      If Google cannot do it the answer is 502 `calendar_refused` / 503 `calendar_unavailable` and NOTHING is deleted, storage
 *      included. A meeting whose planned end has passed, one no longer in `draft`, a cancelled one and an unscheduled one make no
 *      Google call at all (src/calendar/cancel.ts).
 *   1. the storage prefixes go next: the transient transcription bucket's `transcribe/<id>/`
 *      (a transcript copy and staged audio, ADR 20261105-meetings-ai-providers-google-cloud-eu, AC-4.12), then `meetings/<id>/`. If either
 *      fails the answer is 503 `storage_unavailable` and nothing at all has been deleted, so the
 *      meeting can be deleted again later; the reverse order would orphan audio no row points to.
 *      The transient one goes first because losing it costs nothing, whereas audio deleted from
 *      the main bucket under a meeting that still exists would be a lie the row tells.
 *   2. one transaction: drop the meeting's titled outbox rows, record the `deleted` host
 *      notice (no title, no date-time), the `deleted` task notice (before the row goes: its seq is taken from it; only while the
 *      calendar is switched on, as the outbox's jobs are), the `deleted` hours notice for hours-api (when the meeting's hours
 *      were ever announced, specs/20261112-meeting-hours) and the content-free `meeting_deletion` entry, then
 *      delete the meeting, whose rows (the `calendar_event` too) cascade. The notices and their retry jobs outlive it.
 *   3. after the commit, the one awaited notice attempt (a down host never blocks this),
 *      and a last sweep of the prefix for a chunk that landed while we were deleting.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { selfScoped } from "../auth/guards";
import type { AuthzVariables } from "../auth/authz.middleware";
import { db } from "../lib/db";
import { IdParams, commonErrors } from "../lib/http";
import { requireIdentities } from "../lib/identities";
import { ProblemError, forbidden, validationHook } from "../lib/problem";
import { requireTransientStorage, transientKeys } from "../lib/google/transientStorage";
import { objectKeys, requireStorage } from "../lib/storage";
import { getCalendarAccess } from "../calendar/access";
import { cancelEventForDeletion, needsEventCancellation, wakeChannels, type EventHold } from "../calendar/cancel";
import { calendarEnabled } from "../calendar/featureSwitch";
import { recordTaskNotice } from "../calendar/taskNotices";
import { deliverNotices, recordNotice } from "../hosts/notices";
import { recordHoursNotice } from "../hours/record";
import { callerOf } from "./caller";
import { lockMeeting } from "./lock";
import { loadMeetingForVisibility, meetingNotFound, resolveAccess } from "./visibility";

const deleteMeeting = createRoute({
  method: "delete",
  path: "/meetings/{id}",
  tags: ["Meetings"],
  summary: "Delete a meeting for good (its creator, or a holder of meeting:erase)",
  middleware: selfScoped,
  request: { params: IdParams },
  responses: {
    204: { description: "Deleted" },
    401: commonErrors[401],
    403: { description: "creator_only (a participant), or frozen (the creator's account is deactivated)" },
    404: { description: "Not found (identical for a meeting the caller may not open)" },
    502: { description: "calendar_refused: the meeting's calendar event could not be cancelled, nothing was deleted (A3)" },
    503: { description: "storage_unavailable or calendar_unavailable (nothing was deleted), or the creator could not be checked" },
  },
});

export const deleteRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

const storageUnavailable = () =>
  new ProblemError({ status: 503, code: "storage_unavailable", detail: "The recording could not be deleted right now; nothing was deleted, try again" });

deleteRouter.openapi(deleteMeeting, async (c) => {
  const { id } = c.req.valid("param");
  const caller = callerOf(c);

  const meeting = await loadMeetingForVisibility(id);
  if (!meeting) throw meetingNotFound();

  let via: "creator" | "erase";
  if (meeting.creatorUserId === caller.userId) {
    // The creator's own path needs the account active; an erase right is a way round a frozen one.
    let active: boolean;
    try {
      const found = await requireIdentities(caller.authorization, [caller.userId]);
      active = found.get(caller.userId)?.status === "active";
    } catch (error) {
      if (!caller.holdsErase) throw error;
      active = false;
    }
    if (active) via = "creator";
    else if (caller.holdsErase) via = "erase";
    else throw forbidden("The creator's account is deactivated: this meeting is frozen", "frozen");
  } else if (caller.holdsErase) {
    via = "erase";
  } else {
    // Someone who can open it is told they may not delete it; anyone else gets the identical 404.
    const access = await resolveAccess(meeting, caller);
    if (access.role === null) throw meetingNotFound();
    throw forbidden("Only the creator of the meeting can do this", "creator_only");
  }

  // 0. A scheduled future draft: its event is cancelled first, as the creator or as the stored organiser (A8). A failure deletes nothing.
  let hold: EventHold | null = null;
  const event = await needsEventCancellation(id);
  if (event !== null) {
    const session = via === "creator" ? getCalendarAccess().forRequest(c) : getCalendarAccess().forOrganiser(event.organiserEmail);
    hold = await cancelEventForDeletion({ meetingId: id, session });
  }

  // 1. The audio next: a failure here deletes nothing (AC-4.6). The event may already be cancelled then (the creator tries again; the
  //    meeting is then a cancelled one, which is deleted without Google).
  const storage = requireStorage();
  const prefix = objectKeys.prefix(id);
  const transientPrefix = transientKeys.prefix(id);
  try {
    await (await requireTransientStorage()).deletePrefix(transientPrefix);
    await storage.deletePrefix(prefix);
  } catch {
    await hold?.release();
    console.error("[meetings] storage refused to delete a meeting's objects; nothing was deleted");
    throw storageUnavailable();
  }

  // 2. The rows, the content-free trace and the host's notice, in one transaction.
  let committed: { noticeId: string | null; scheduled: boolean };
  try {
    committed = await db.$transaction(async (tx) => {
      await lockMeeting(tx, id);
      const row = await tx.meeting.findUniqueOrThrow({
        where: { id },
        select: { creatorUserId: true, hostApp: true, hostEntityType: true, hostEntityId: true, calendarEvent: { select: { meetingId: true } } },
      });
      // Notices that still hold the title (a failed linked / changed) go with the meeting.
      await tx.hostNotice.deleteMany({ where: { meetingId: id, policy: "manual" } });
      const noticeId =
        row.hostApp !== null && row.hostEntityType !== null && row.hostEntityId !== null
          ? await recordNotice(tx, { id, creatorUserId: row.creatorUserId }, { app: row.hostApp, entityType: row.hostEntityType, entityId: row.hostEntityId }, { event: "deleted" })
          : null;
      // The origin task's line goes too (AC-6.6), BEFORE the row: the task outbox takes its seq from it. Its jobs are calendar jobs, so
      // with the calendar switched off none can be queued: the delete still works, and the line is left to the task's own owner.
      if (calendarEnabled()) await recordTaskNotice(tx, id, { event: "deleted" });
      // hours-api removes the untouched entries of a deleted meeting (AC-3.4): the notice, with its version, is taken while the row
      // still exists, and outlives it (no foreign key; its job carries no meeting id, so the cascade below leaves both alone).
      await recordHoursNotice(tx, id, { deleted: true });
      await tx.meetingDeletion.create({ data: { meetingId: id, deletedByUserId: caller.userId, via } });
      await tx.meeting.delete({ where: { id } });
      return { noticeId, scheduled: row.calendarEvent !== null };
    });
  } catch (error) {
    // Nothing was deleted. The event may already be cancelled: the sync then cancels the meeting, and the next delete makes no Google call.
    await hold?.release();
    throw error;
  }
  const noticeId = committed.noticeId;

  // 3. After the commit: tell the host (never blocking), and sweep what landed meanwhile.
  await deliverNotices([noticeId]);
  // A scheduled meeting is gone: the organiser's watch may have nothing left to watch.
  if (committed.scheduled) await wakeChannels();
  // The deletion has committed: nothing below may turn it into an error, however the sweep fails (a rejection,
  // a synchronous throw, the storage not being obtainable). Logged without an id or the provider's text.
  try {
    await storage.deletePrefix(prefix);
  } catch {
    // The bucket's own lifecycle rule removes any straggler within 30 days (ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup).
    console.warn("[meetings] late sweep of a deleted meeting's prefix failed");
  }
  // A Speech operation still running at deletion time can write its output after step 1: that is a transcript,
  // swept here if the process is alive, else by the next attempt's start or the bucket's 1-day rule (plan G-2).
  try {
    await (await requireTransientStorage()).deletePrefix(transientPrefix);
  } catch {
    console.warn("[meetings] late sweep of a deleted meeting's transient prefix failed");
  }
  return c.body(null, 204);
});

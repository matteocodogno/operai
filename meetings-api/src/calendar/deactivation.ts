/**
 * A deactivated creator leaves no orphan invitations (specs/20261126-meeting-scheduling T28; plan.md § Reminders, deactivation;
 * AC-10.1, AC-10.2, AC-10.3, A7, PA-2, ADR candidate C5).
 *
 * One pass of the `calendar_deactivation` singleton (every 20 minutes, `jobs/singletons.ts`):
 *
 *   1. WHO. The distinct creators of scheduled `draft` meetings whose planned start is still ahead. Nobody else is asked about: a
 *      past or non-draft meeting stays as it is (frozen, as any meeting of a deactivated account: AC-10.2).
 *   2. ASKED. auth's `POST /system/users/status` in batches of 100 (`lib/userStatus.ts`). Only `deleted` acts; `active`, `unknown`
 *      and an answer that did not come change nothing (AC-10.3: a reactivated account un-cancels nothing, because nothing here ever
 *      un-cancels; a creator that is `active` again simply is not picked).
 *   3. EACH such meeting, one after the other, the same sequence as a creator's cancel (`cancel.ts`) with the creator's absence in
 *      place of their session:
 *        a. the write lease on the `calendar_event` (compare-and-set): a change in flight, or the sync, holds it: left for the next run
 *        b. Google `events.delete(sendUpdates=all)` as the STORED ORGANISER (`getCalendarAccess().forOrganiser(<row>.organiserEmail)`;
 *           nobody is there to be the caller). 404 / 410 = already gone = done
 *             - `not_available` / `refused`: the Workspace account can no longer be acted on (A7, PA-2). The meeting is cancelled in
 *               Operai ANYWAY, no retry, the event is left to Google, and ONE line is written for an administrator (below)
 *             - `unavailable` / timeout: nothing changed, the lease is released, the meeting stays `draft` and the next run does it
 *        c. ONE transaction under the meeting's lock (`lockMeeting`): the status, the version and the lease are checked again, then
 *           `status=cancelled`, `cancelledVia=deactivation`, the version + 1, the lease released, the `cancelled` host notice and the
 *           `cancelled` task notice (both until delivered: nobody is there to press "Try again")
 *        d. after the commit: the host notice's one awaited attempt, and (once per pass) the channel wake-up, which stops the
 *           channel of an organiser left with no followed meeting
 *
 * If c fails after Google deleted the event the meeting is still `draft` and its event is gone: the next run finds 404 / 410 and
 * finishes. A pass that left anything for the next run says so (`DeactivationIncomplete`), so the singleton comes back in 5 minutes
 * instead of 20, and AC-10.1's hour holds with room for retries.
 *
 * LOGS carry closed codes only. The one exception is the administrator's line, which the task asks for and which names the MEETING
 * id and nothing else (no address, title, creator or Google text):
 *
 *   `[calendar] deactivation: event left to Google meeting=<id>`
 */

import { deliverNotices } from "../hosts/notices";
import { db } from "../lib/db";
import { Prisma } from "../lib/generated/prisma/client";
import { fetchUserStatuses, type UserStatusAnswer } from "../lib/userStatus";
import { lockMeeting } from "../meetings/lock";
import { getCalendarAccess } from "./access";
import { cancelInTransaction, wakeChannels } from "./cancel";
import { calendarEnabled } from "./featureSwitch";
import { asCalendarError } from "./scheduleService";
import { LEASE_HOLDER_SELECT, LeaseLost, claimWriteLease, holdsWriteLease, releaseWriteLease } from "./writeLease";

/** The line an administrator looks for. Exported so a test (and the T31 sweep) names the one string. */
export const EVENT_LEFT_TO_GOOGLE = "[calendar] deactivation: event left to Google";

export interface DeactivationDeps {
  readonly now?: () => Date;
  /** Default: auth's `POST /system/users/status` through `lib/userStatus.ts`. */
  readonly statuses?: (userIds: readonly string[]) => Promise<UserStatusAnswer>;
}

export interface DeactivationSummary {
  /** Creators asked about. */
  readonly creators: number;
  /** Meetings that became `cancelled` (the event deleted or already gone). */
  readonly cancelled: number;
  /** Of those, meetings whose event was left to Google (A7). */
  readonly leftToGoogle: number;
  /** Meetings (or an answer) left for the next run. */
  readonly retry: number;
}

/** The pass left work for the next run: the singleton's failure path brings it back after 5 minutes. */
export class DeactivationIncomplete extends Error {
  constructor() {
    super("deactivation pass incomplete");
    this.name = "DeactivationIncomplete";
  }
}

// ─── One meeting ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Outcome = "cancelled" | "left_to_google" | "skipped" | "retry";

/** A scheduled draft whose planned start is ahead: the only meetings this job may touch. */
const futureScheduledDraft = (at: Date): Prisma.MeetingWhereInput => ({ status: "draft", startsAt: { gt: at }, calendarEvent: { isNot: null } });

const targetSelect = {
  creatorUserId: true,
  startsAt: true,
  scheduleVersion: true,
  hostApp: true,
  hostEntityType: true,
  hostEntityId: true,
  calendarEvent: { select: { googleEventId: true, organiserEmail: true } },
} satisfies Prisma.MeetingSelect;

async function commitCancel(
  meetingId: string,
  target: { scheduleVersion: number; googleEventId: string; hostApp: string | null; hostEntityType: string | null; hostEntityId: string | null },
  lease: Date,
  at: Date,
): Promise<string | null> {
  return db.$transaction(async (tx) => {
    await lockMeeting(tx, meetingId);
    const current = await tx.meeting.findUniqueOrThrow({
      where: { id: meetingId },
      select: { status: true, scheduleVersion: true, creatorUserId: true, startsAt: true, calendarEvent: { select: LEASE_HOLDER_SELECT } },
    });
    // Somebody else got there while Google was asked (the creator, the sync): the lease is not ours any more, nothing is written.
    if (current.status !== "draft" || !holdsWriteLease(current, { googleEventId: target.googleEventId, lease, scheduleVersion: target.scheduleVersion })) {
      throw new LeaseLost("deactivation lease lost");
    }

    return cancelInTransaction(tx, {
      meetingId,
      at,
      status: "cancelled",
      cancelledVia: "deactivation",
      clearLease: true,
      creatorUserId: current.creatorUserId,
      startsAt: current.startsAt,
      host: target,
    });
  });
}

async function deactivateMeeting(meetingId: string, at: Date): Promise<Outcome> {
  const row = await db.meeting.findFirst({ where: { id: meetingId, ...futureScheduledDraft(at) }, select: targetSelect });
  const event = row?.calendarEvent;
  if (!row || !event) return "skipped";

  const lease = await claimWriteLease(meetingId, row.scheduleVersion, at);
  if (lease === null) {
    // Held by a change or another cancel, or changed since the read. Gone from the set (cancelled, moved to the past)? Then nothing to do.
    const again = await db.meeting.findFirst({ where: { id: meetingId, ...futureScheduledDraft(at) }, select: { id: true } });
    return again ? "retry" : "skipped";
  }

  let leftToGoogle = false;
  try {
    await getCalendarAccess().forOrganiser(event.organiserEmail).deleteEvent(event.googleEventId, "all");
  } catch (error) {
    const e = asCalendarError(error);
    if (e.isGone) {
      // already gone: done
    } else if (e.code === "not_available" || e.code === "refused") {
      // The organiser's Workspace account can no longer be acted on (A7, PA-2): cancel here anyway, leave the event to Google.
      leftToGoogle = true;
    } else {
      await releaseWriteLease(meetingId, lease);
      return "retry";
    }
  }

  let noticeId: string | null;
  try {
    noticeId = await commitCancel(
      meetingId,
      { scheduleVersion: row.scheduleVersion, googleEventId: event.googleEventId, hostApp: row.hostApp, hostEntityType: row.hostEntityType, hostEntityId: row.hostEntityId },
      lease,
      at,
    );
  } catch (error) {
    await releaseWriteLease(meetingId, lease);
    if (!(error instanceof LeaseLost)) console.error(`[calendar] deactivation transaction failed code=${error instanceof Error ? error.name : "unexpected"}`);
    // The event may be gone already; the next run finds 404 / 410 and finishes (or finds the meeting changed and leaves it).
    return "retry";
  }

  if (leftToGoogle) console.error(`${EVENT_LEFT_TO_GOOGLE} meeting=${meetingId}`);
  await deliverNotices([noticeId]);
  return leftToGoogle ? "left_to_google" : "cancelled";
}

// ─── One pass ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function runDeactivation(deps: DeactivationDeps = {}): Promise<DeactivationSummary> {
  const at = (deps.now ?? (() => new Date()))();
  const none: DeactivationSummary = { creators: 0, cancelled: 0, leftToGoogle: 0, retry: 0 };
  if (!calendarEnabled()) return none;

  const rows = await db.meeting.findMany({ where: futureScheduledDraft(at), distinct: ["creatorUserId"], select: { creatorUserId: true } });
  const creators = rows.map((r) => r.creatorUserId);
  if (creators.length === 0) return none;

  const answer = await (deps.statuses ?? ((ids) => fetchUserStatuses(ids)))(creators);
  let cancelled = 0;
  let leftToGoogle = 0;
  let retry = answer.complete ? 0 : 1;

  for (const creator of creators) {
    if (answer.statuses.get(creator) !== "deleted") continue;
    const meetings = await db.meeting.findMany({ where: { creatorUserId: creator, ...futureScheduledDraft(at) }, select: { id: true }, orderBy: { startsAt: "asc" } });
    for (const { id } of meetings) {
      let outcome: Outcome;
      try {
        outcome = await deactivateMeeting(id, at);
      } catch (error) {
        console.error(`[calendar] deactivation failed code=${error instanceof Error ? error.name : "unexpected"}`);
        outcome = "retry";
      }
      if (outcome === "cancelled" || outcome === "left_to_google") cancelled++;
      if (outcome === "left_to_google") leftToGoogle++;
      if (outcome === "retry") retry++;
    }
  }

  // Once per pass: a channel whose organiser has no followed meeting left is stopped (T24).
  if (cancelled > 0) await wakeChannels();
  return { creators: creators.length, cancelled, leftToGoogle, retry };
}

/**
 * The change path of a scheduled meeting (specs/20261126-meeting-scheduling plan.md § Atomicity of create and change → Change;
 * AC-1.3, AC-1.7, AC-3.1, AC-4.1, AC-4.2, AC-4.5, AC-4.6, AC-5.5, AC-9.3, A9). `PATCH /meetings/{id}/schedule` is a thin route over
 * `changeSchedule`:
 *
 *   1. what the meeting is now, judged in the plan's order: `draft` (else 409 `not_draft`, AC-4.6), scheduled (else 409
 *      `not_scheduled`), `If-Match: "s<scheduleVersion>"` (absent or malformed 428, other than the stored one 412 `stale`)
 *   2. the stored meeting MERGED with the partial body, judged by the one validator (T15): the same rules as a create. A time the body
 *      does not change is NOT judged again: a meeting Google moved into the past (A9) still takes a new title
 *   3. the invitees: asked of the directory only when the body gives the participants; otherwise the addresses already invited
 *   4. nothing differs from what is stored: 200, no Google call, no version, no notice
 *   5. the write lease on the `calendar_event` (compare-and-set on the version; 0 rows is 412 `stale`): the sync skips a leased meeting
 *   6. Google `events.patch` with `If-Match: <stored etag>` and `sendUpdates=all`:
 *        412, or the event is gone       -> 409 `calendar_changed` (a change in Google the sync has not applied yet)
 *        not_available                   -> 422 `calendar_not_available`
 *        refused                         -> 502 `calendar_refused`
 *        transient / timeout             -> 503 `calendar_unavailable`
 *      every failure: the meeting is as it was and the lease is released (AC-4.2)
 *   7. ONE transaction under the meeting's lock: the meeting, the event's etag and `updated`, the participants, the version + 1, the
 *      `changed` notices (host: only for a new title or start; task: only for a new start), the two reminders when the planned time
 *      moved, the lease released
 *   8. after the commit, best effort: one awaited host-notice attempt, the "added" notification, the channel wake-up
 *
 * A transaction that fails after Google accepted leaves the event with the new values and the meeting with the old ones: the next
 * sync sees a newer `updated` and applies the title and the time (plan R4), so the meeting converges on what the creator asked. Only
 * the guests are not taken back from Google (AC-5.5): the creator repeats the change. A write that timed out may have landed too, and
 * ends the same way, because the lease is released and Google then holds the newer etag.
 *
 * Nothing in this file is logged with an id, an address, a title or Google's text: only closed codes.
 */

import { deliverNotices, recordNotice } from "../hosts/notices";
import { wakeSingleton } from "../jobs/singletons";
import { db } from "../lib/db";
import { Prisma } from "../lib/generated/prisma/client";
import { announce } from "../lib/notify";
import { ProblemError, conflict } from "../lib/problem";
import { lockMeeting } from "../meetings/lock";
import type { ViewCaller } from "../meetings/view";
import { meetingNotFound } from "../meetings/visibility";
import type { CalendarSession } from "./access";
import type { EventWriteResult, PatchEventInput } from "./calendarClient";
import { enqueueReminders } from "./reminders";
import {
  asCalendarError,
  attendeesOf,
  calendarNotAvailable,
  eventDescription,
  inviteesOf,
  reconcileParticipants,
  validationFailed,
  type Invitee,
  type ParticipantRow,
} from "./scheduleService";
import { recordTaskNotice } from "./taskNotices";
import { validateSchedule, type ValidSchedule } from "./validate";

/** How long a change holds the event (plan step 2). Google calls are 8 s each. */
export const WRITE_LEASE_MS = 30_000;

// ─── Answers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const notDraft = (): ProblemError => conflict("not_draft", "This meeting is no longer a draft: its calendar event is not changed any more");
const notScheduled = (): ProblemError => conflict("not_scheduled", "This meeting is not on the calendar");
const calendarChanged = (): ProblemError =>
  conflict("calendar_changed", "The event was changed in Google Calendar and the meeting is catching up. Check it and try again");

const stale = (): ProblemError => new ProblemError({ status: 412, code: "stale", detail: "The meeting changed since you loaded it. Reload and try again" });
const preconditionRequired = (): ProblemError =>
  new ProblemError({
    status: 428,
    code: "precondition_required",
    detail: 'This change needs an If-Match header carrying the schedule version you edited, e.g. If-Match: "s3"',
  });

const calendarRefused = (): ProblemError =>
  new ProblemError({ status: 502, code: "calendar_refused", detail: "The calendar did not accept the change. Nothing was changed" });
const calendarUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "calendar_unavailable", detail: "The calendar cannot be reached right now. Nothing was changed; try again" });
const notSaved = (): ProblemError =>
  new ProblemError({
    status: 503,
    code: "calendar_unavailable",
    detail: "The change reached the calendar but could not be saved here. Try again in a moment",
  });

// ─── The request ─────────────────────────────────────────────────────────────────────────────────────────────────────

const IF_MATCH = /^"s(\d{1,9})"$/;

/** The version the caller's `If-Match` names (`"s<n>"`). Absent, weak, a list or malformed is a 428: the caller must say which version it edited. */
export function parseScheduleIfMatch(header: string | undefined): number {
  const match = header === undefined ? null : IF_MATCH.exec(header.trim());
  if (!match) throw preconditionRequired();
  return Number(match[1]);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The validator's own shape of an instant (an ISO 8601 date-time WITH an offset). */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Absent from the body, or the very instant the meeting already has. Anything else (a different instant, or one that is not an instant) is a change. */
function sameInstantOrAbsent(raw: unknown, stored: Date): boolean {
  if (raw === undefined) return true;
  return typeof raw === "string" && ISO_INSTANT.test(raw.trim()) && Date.parse(raw.trim()) === stored.getTime();
}

const HOUR_MS = 3_600_000;

interface StoredMeeting {
  readonly creatorUserId: string;
  readonly title: string;
  readonly format: "in_person" | "online";
  readonly language: "en" | "it";
  readonly startsAt: Date;
  readonly plannedEndsAt: Date;
  readonly scheduleVersion: number;
  readonly hostApp: string | null;
  readonly hostEntityType: string | null;
  readonly hostEntityId: string | null;
  readonly timeZone: string;
  readonly organiserEmail: string;
  readonly participants: readonly ParticipantRow[];
}

/** The invitations that already went out, as the invitees they were (the addresses are the stored ones). */
const inviteesFromRows = (rows: readonly ParticipantRow[]): Invitee[] =>
  rows.map((r) => ({
    kind: r.userId !== null ? "user" : "external",
    email: r.email as string,
    userId: r.userId,
    name: r.userId !== null ? null : r.externalName,
    organisation: r.userId !== null ? null : r.externalOrganisation,
  }));

/** Does the list of invitees equal the participants the meeting has (the same people at the same addresses)? */
function sameInvitees(rows: readonly ParticipantRow[], invitees: readonly Invitee[]): boolean {
  if (rows.length !== invitees.length) return false;
  return invitees.every((i) =>
    rows.some((r) =>
      i.kind === "user"
        ? r.userId === i.userId && r.email === i.email
        : r.userId === null && r.externalName === i.name && r.externalOrganisation === i.organisation && r.email === i.email,
    ),
  );
}

// ─── The lease ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A `timestamp(3)` (UTC) value from an instant, independent of the session's time zone. */
const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * ONE statement: the meeting is still a `draft` at the version the caller edited, and no other change holds the event (no lease, or
 * an expired one). `false` = 412 `stale`.
 */
async function claimWriteLease(meetingId: string, version: number, at: Date, lease: Date): Promise<boolean> {
  const rows = await db.$executeRaw`
    UPDATE "calendar_event" ce SET "writeLeaseUntil" = ${ts(lease)}
    FROM "meeting" m
    WHERE ce."meetingId" = ${meetingId} AND m."id" = ce."meetingId"
      AND m."scheduleVersion" = ${version} AND m."status" = 'draft'
      AND (ce."writeLeaseUntil" IS NULL OR ce."writeLeaseUntil" < ${ts(at)})`;
  return rows === 1;
}

/** Gives the event back. Only the holder's own lease: one taken over meanwhile is left alone. Never throws (the lease expires by itself). */
async function releaseWriteLease(meetingId: string, lease: Date): Promise<void> {
  try {
    await db.calendarEvent.updateMany({ where: { meetingId, writeLeaseUntil: lease }, data: { writeLeaseUntil: null } });
  } catch {
    console.warn("[calendar] could not release a write lease, it expires by itself");
  }
}

// ─── The transaction ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The lease or the version is no longer this change's: another writer has been at the meeting. Nothing was written. */
class ChangeLost extends Error {
  constructor() {
    super("schedule change lost");
    this.name = "ChangeLost";
  }
}

interface Committed {
  readonly noticeId: string | null;
  readonly added: readonly string[];
}

interface Change {
  readonly meetingId: string;
  readonly stored: StoredMeeting;
  readonly schedule: ValidSchedule;
  /** `null`: the body did not give the participants, so they stay as they are. */
  readonly invitees: readonly Invitee[] | null;
  readonly written: EventWriteResult;
  readonly lease: Date;
  readonly googleEventId: string;
  readonly meet: boolean;
  readonly actorId: string;
  readonly at: Date;
}

async function commitChange(change: Change): Promise<Committed> {
  const { meetingId, stored, schedule, invitees, written, lease, googleEventId, meet, actorId, at } = change;
  const startMoved = schedule.plannedStart.getTime() !== stored.startsAt.getTime();
  const endMoved = schedule.plannedEnd.getTime() !== stored.plannedEndsAt.getTime();

  return db.$transaction(async (tx) => {
    await lockMeeting(tx, meetingId);
    const current = await tx.meeting.findUniqueOrThrow({
      where: { id: meetingId },
      select: {
        status: true,
        scheduleVersion: true,
        creatorUserId: true,
        calendarEvent: { select: { googleEventId: true, writeLeaseUntil: true } },
        participants: {
          select: { id: true, userId: true, externalName: true, externalOrganisation: true, email: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      },
    });
    // The meeting left `draft` (recording started, a cancellation) while Google was asked: the event cannot be taken back, and the
    // caller is told why (AC-4.6). Nothing is written here.
    if (current.status !== "draft") throw notDraft();
    const holder = current.calendarEvent;
    if (
      !holder ||
      holder.googleEventId !== googleEventId ||
      holder.writeLeaseUntil?.getTime() !== lease.getTime() ||
      current.scheduleVersion !== stored.scheduleVersion
    ) {
      throw new ChangeLost();
    }

    await tx.meeting.update({
      where: { id: meetingId },
      data: {
        title: schedule.title,
        format: schedule.format,
        language: schedule.language,
        startsAt: schedule.plannedStart,
        plannedEndsAt: schedule.plannedEnd,
        scheduleVersion: { increment: 1 },
      },
    });
    await tx.calendarEvent.update({
      where: { meetingId },
      data: { etag: written.etag, googleUpdatedAt: new Date(written.updated), timeZone: schedule.timeZone, conference: meet, writeLeaseUntil: null },
    });

    // Kept guests keep their answers; a guest whose address changed starts again (Google's own rule for a patched list).
    const added = invitees === null ? [] : await reconcileParticipants(tx, meetingId, current.participants, invitees, actorId, false);

    // The host: only for a new title or start (a replayed or format-only change tells it nothing), by the creator's own hand: manual.
    const host =
      stored.hostApp !== null && stored.hostEntityType !== null && stored.hostEntityId !== null
        ? { app: stored.hostApp, entityType: stored.hostEntityType, entityId: stored.hostEntityId }
        : null;
    const noticeId =
      host === null
        ? null
        : await recordNotice(
            tx,
            { id: meetingId, creatorUserId: current.creatorUserId },
            host,
            {
              event: "changed",
              title: schedule.title,
              startsAt: schedule.plannedStart,
              scheduled: true,
              was: { title: stored.title, startsAt: stored.startsAt },
            },
            at,
          );
    // The task's line shows the planned start only.
    if (startMoved) await recordTaskNotice(tx, meetingId, { event: "changed", plannedStart: schedule.plannedStart }, at);
    // The old jobs find another planned time in the meeting and do nothing (AC-9.3).
    if (startMoved || endMoved) await enqueueReminders(tx, { id: meetingId, startsAt: schedule.plannedStart, plannedEndsAt: schedule.plannedEnd });

    return { noticeId, added };
  });
}

/** What the database says about a transaction that threw: did it commit anyway (the answer was lost), or not, or can we not tell. */
export async function probeCommit(meetingId: string, expectedVersion: number, etag: string): Promise<"committed" | "absent" | "unknown"> {
  try {
    const row = await db.meeting.findUnique({ where: { id: meetingId }, select: { scheduleVersion: true, calendarEvent: { select: { etag: true } } } });
    return row !== null && row.scheduleVersion === expectedVersion + 1 && row.calendarEvent?.etag === etag ? "committed" : "absent";
  } catch {
    return "unknown";
  }
}

// ─── The use case ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ChangeScheduleInput {
  /** The parsed JSON body (any value: the validator names what is wrong). Members it lacks keep the meeting's own. */
  readonly body: unknown;
  /** The raw `If-Match` header. */
  readonly ifMatch: string | undefined;
  /** The meeting of the route. The route has already opened it for the caller and applied creator control (404, 403 `creator_only` / `frozen`). */
  readonly meetingId: string;
  readonly caller: Pick<ViewCaller, "userId" | "authorization">;
  /** `getCalendarAccess().forRequest(c)`: the organiser is the verified JWT email, nobody else. */
  readonly session: CalendarSession;
  readonly now?: () => Date;
}

/** `changed`: Google and the meeting now carry the new values (200). `unchanged`: the body asked for what the meeting already is: nothing was written and Google was not asked (200). */
export type ChangeOutcome = { readonly kind: "changed" | "unchanged" };

export async function changeSchedule(input: ChangeScheduleInput): Promise<ChangeOutcome> {
  const clock = input.now ?? (() => new Date());
  const { meetingId, caller, session } = input;

  // 1. What the meeting is now, in the plan's order.
  const row = await db.meeting.findUnique({
    where: { id: meetingId },
    select: {
      status: true,
      creatorUserId: true,
      title: true,
      format: true,
      language: true,
      startsAt: true,
      plannedEndsAt: true,
      scheduleVersion: true,
      hostApp: true,
      hostEntityType: true,
      hostEntityId: true,
      calendarEvent: { select: { timeZone: true, organiserEmail: true } },
      participants: {
        select: { id: true, userId: true, externalName: true, externalOrganisation: true, email: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!row) throw meetingNotFound();
  if (row.status !== "draft") throw notDraft();
  if (!row.calendarEvent || row.plannedEndsAt === null) throw notScheduled();
  const stored: StoredMeeting = {
    creatorUserId: row.creatorUserId,
    title: row.title,
    format: row.format,
    language: row.language,
    startsAt: row.startsAt,
    plannedEndsAt: row.plannedEndsAt,
    scheduleVersion: row.scheduleVersion,
    hostApp: row.hostApp,
    hostEntityType: row.hostEntityType,
    hostEntityId: row.hostEntityId,
    timeZone: row.calendarEvent.timeZone,
    organiserEmail: row.calendarEvent.organiserEmail,
    participants: row.participants,
  };

  const expected = parseScheduleIfMatch(input.ifMatch);
  if (expected !== stored.scheduleVersion) throw stale();

  // 2. The stored meeting merged with the partial body, judged by the one validator.
  if (!isRecord(input.body)) throw validationFailed([{ field: "body", code: "invalid" }]);
  const body = input.body;
  /** A member of the body, or the meeting's own when the body leaves it out. A `null` is a member given (and judged), not a member left out. */
  const pick = (key: string, own: unknown): unknown => (body[key] !== undefined ? body[key] : own);
  const participantsGiven = body["participants"] !== undefined;

  const startChanged = !sameInstantOrAbsent(body["plannedStart"], stored.startsAt);
  const endChanged = !sameInstantOrAbsent(body["plannedEnd"], stored.plannedEndsAt);
  const timeChanged = startChanged || endChanged;
  const at = clock();

  // A time the change does not touch is not judged again (A9: Google's time is taken as it is, in the past or longer than 3 hours).
  // - neither moved: the validator sees a placeholder, and the meeting's own instants are put back
  // - only the end moved: the start is judged against the stored start (the pair), but never as "in the future"
  const placeholderStart = new Date(at.getTime() + HOUR_MS);
  const merged = {
    title: pick("title", stored.title),
    format: pick("format", stored.format),
    language: pick("language", stored.language),
    plannedStart: timeChanged ? pick("plannedStart", stored.startsAt.toISOString()) : placeholderStart.toISOString(),
    plannedEnd: timeChanged ? pick("plannedEnd", stored.plannedEndsAt.toISOString()) : new Date(placeholderStart.getTime() + HOUR_MS).toISOString(),
    timeZone: pick("timeZone", stored.timeZone),
    participants: participantsGiven
      ? body["participants"]
      : stored.participants.map((r) =>
          r.userId !== null
            ? { kind: "user", userId: r.userId }
            : { kind: "external", name: r.externalName, organisation: r.externalOrganisation, email: r.email },
        ),
  };
  const validatedAt = timeChanged && !startChanged ? new Date(Math.min(at.getTime(), stored.startsAt.getTime() - 1)) : at;
  const checked = validateSchedule(merged, { now: () => validatedAt, creatorUserId: stored.creatorUserId });
  if (!checked.ok) throw validationFailed(checked.errors);
  const schedule: ValidSchedule = timeChanged ? checked.value : { ...checked.value, plannedStart: stored.startsAt, plannedEnd: stored.plannedEndsAt };

  // AC-1.9: an address outside the domains has no calendar to act on. No network call. And the event is on the calendar it was made on:
  // a creator whose address changed since cannot act on it from here (the jobs act as the stored organiser; a request never does).
  if (!session.inDomain) throw calendarNotAvailable();
  if (session.email !== stored.organiserEmail) throw calendarRefused();

  // 3. The invitees: the directory is asked only for a list the body gives; otherwise the addresses that were invited stay.
  const keepsAddresses = !participantsGiven && stored.participants.every((p) => p.email !== null);
  const invitees = keepsAddresses ? inviteesFromRows(stored.participants) : await inviteesOf(schedule, caller.authorization, session.email);
  const participantsChanged = participantsGiven && !sameInvitees(stored.participants, invitees);

  // 4. Nothing to change: nothing is written, and the guests are not mailed again.
  const timeZoneChanged = schedule.timeZone !== stored.timeZone;
  if (
    schedule.title === stored.title &&
    schedule.format === stored.format &&
    schedule.language === stored.language &&
    !timeChanged &&
    !timeZoneChanged &&
    !participantsChanged
  ) {
    return { kind: "unchanged" };
  }

  // 5. The write lease: the sync never applies a half-made change, and a second change at the same version loses.
  const lease = new Date(at.getTime() + WRITE_LEASE_MS);
  if (!(await claimWriteLease(meetingId, stored.scheduleVersion, at, lease))) throw stale();

  // 6. Google. The etag is read under the lease: the sync does not move it now.
  let written: EventWriteResult;
  let googleEventId: string;
  const meet = schedule.format === "online";
  try {
    const event = await db.calendarEvent.findUnique({ where: { meetingId }, select: { googleEventId: true, etag: true, conference: true } });
    if (!event) throw meetingNotFound();
    googleEventId = event.googleEventId;
    const patch: PatchEventInput = {
      ...(schedule.title !== stored.title ? { summary: schedule.title } : {}),
      // Every change rewrites the description (AC-3.1), in the possibly new language, and sets the guests to the participants (AC-5.5).
      description: eventDescription(schedule.language, meetingId),
      ...(timeChanged || timeZoneChanged
        ? {
            start: { dateTime: schedule.plannedStart.toISOString(), timeZone: schedule.timeZone },
            end: { dateTime: schedule.plannedEnd.toISOString(), timeZone: schedule.timeZone },
          }
        : {}),
      attendees: attendeesOf(session.email, invitees),
      // The Meet follows the format (AC-1.7): a request when the event has none, removed when it should have none. The request id is
      // the version the change makes, so the same change repeated never makes a second Meet.
      ...(meet !== event.conference
        ? { conference: meet ? { requestId: `${meetingId}-${stored.scheduleVersion + 1}`, type: "hangoutsMeet" as const } : null }
        : {}),
      ifMatch: event.etag,
      sendUpdates: "all",
    };
    try {
      written = await session.patchEvent(event.googleEventId, patch);
    } catch (error) {
      const e = asCalendarError(error);
      if (e.code === "changed" || e.isGone) throw calendarChanged();
      if (e.code === "not_available") throw calendarNotAvailable();
      if (e.code === "refused") throw calendarRefused();
      throw calendarUnavailable();
    }
  } catch (error) {
    await releaseWriteLease(meetingId, lease);
    throw error;
  }

  // 7. The one transaction.
  let committed: Committed;
  try {
    committed = await commitChange({
      meetingId,
      stored,
      schedule,
      invitees: participantsGiven ? invitees : null,
      written,
      lease,
      googleEventId,
      meet,
      actorId: caller.userId,
      at,
    });
  } catch (error) {
    if (error instanceof ProblemError) {
      await releaseWriteLease(meetingId, lease);
      throw error;
    }
    if (error instanceof ChangeLost) {
      // Another writer took the event (this change outlived its lease): Google holds this change, and the sync brings the meeting up to it.
      await releaseWriteLease(meetingId, lease);
      throw calendarChanged();
    }
    console.error("[calendar] schedule change transaction failed");
    // Did it commit after all (the answer was lost)? Only if it did not does the meeting still carry the old values.
    const state = await probeCommit(meetingId, stored.scheduleVersion, written.etag);
    if (state !== "committed") {
      await releaseWriteLease(meetingId, lease);
      throw notSaved();
    }
    // Committed, but what it computed is not known: no notice is delivered from here (the creator's "Try again" is on the meeting) and nobody is told "added".
    committed = { noticeId: null, added: [] };
  }

  // 8. After the commit, best effort: the change exists whatever happens below.
  await deliverNotices([committed.noticeId]);
  if (committed.added.length > 0) {
    announce({ kind: "participant_added", meetingId, meetingTitle: schedule.title, actorId: caller.userId, recipientIds: [...committed.added] });
  }
  try {
    await wakeSingleton("calendar_channels");
  } catch {
    console.warn("[calendar] channel wake-up failed after a change");
  }
  return { kind: "changed" };
}

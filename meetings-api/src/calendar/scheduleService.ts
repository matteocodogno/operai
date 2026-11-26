/**
 * The create path of a scheduled meeting (specs/20261126-meeting-scheduling plan.md § Atomicity of create and change → Create;
 * AC-1.2 to AC-1.9, AC-2.1 to AC-2.6, AC-3.1, AC-3.3, AC-6.4, AC-6.8, AC-9.5; ADR candidate C7). `POST /meetings/schedule` is a thin
 * route over `createScheduledMeeting`; `POST /meetings/{id}/schedule` (T18, AC-7.1 to AC-7.3) is a thin route over
 * `addMeetingToCalendar`, which runs the same steps for the meeting that already exists: the claim, Google first, the event id chosen by
 * Operai, compensation. What differs is only the last transaction: it LOCKS the meeting first (so the rechecks that the draft is still a
 * hosted draft with no event hold until commit), then updates the meeting from the form instead of creating it, and reconciles its
 * participants with the form's list.
 *
 * GOOGLE FIRST, DATABASE SECOND. The meeting row exists only after Google accepted the event, so "no meeting without its event" needs no
 * hidden provisional row. The two halves are tied by an id Operai chose BEFORE asking Google (`schedule_request`, see
 * scheduleRequests.ts): a repeat inserts the same event id, and a crash between the halves is compensated by the `schedule_recovery` job.
 *
 *   1. validate (T15), check the caller's calendar is usable, answer a repeat at once if the key is known
 *   2. as the caller, before anything is written: the host (fail closed), the origin task (fail closed), the invitees' directory
 *      addresses (fail closed), and the addresses against each other
 *   3. claim the request row (the meeting id and the event id are chosen here; the recovery job is armed)
 *   4. `events.insert` as the organiser, `sendUpdates=all`, `conferenceData.createRequest` for `online` only:
 *        definite no (refused / not_available)        -> the request is deleted, nothing exists
 *        409 (an earlier attempt landed)               -> `events.get`, continue only if the event is ours and live
 *        transient or timed out (it may have landed)   -> `events.get`: found, continue; absent or unreadable, the request stays
 *                                                         pending so the recovery job can remove a write that lands late
 *   5. ONE transaction: the request done (compare-and-set on the lease), the meeting (`draft`, `recorded`), its participants with
 *      addresses, the `calendar_event`, the `linked` host notice (`scheduled: true`) and task notice, the two reminders
 *   6. a failed transaction: if the meeting really is not there, `events.delete(sendUpdates=all)` and 503; if it is, the create succeeded
 *   7. after the commit, best effort: one awaited host-notice attempt, the participants' "added" notification, the channel wake-up
 *
 * Nothing in this file is logged with an id, an address, a title or Google's text: only closed codes.
 */

import { verifyHostReference, type HostReference } from "../hosts/reference";
import { deliverNotices, recordNotice } from "../hosts/notices";
import { wakeSingleton } from "../jobs/singletons";
import { db } from "../lib/db";
import { env } from "../lib/env";
import type { Prisma } from "../lib/generated/prisma/client";
import { announce } from "../lib/notify";
import { ProblemError, conflict, unprocessable } from "../lib/problem";
import { lockMeeting } from "../meetings/lock";
import type { ViewCaller } from "../meetings/view";
import { meetingNotFound } from "../meetings/visibility";
import type { CalendarSession } from "./access";
import { CalendarError, type EventAttendee, type InsertEventInput } from "./calendarClient";
import { resolveParticipantEmails } from "./directory";
import { verifyOriginTask } from "./originTask";
import { describe } from "./recordingNotice";
import { enqueueReminders } from "./reminders";
import {
  claimRequest,
  deleteRequest,
  finishRequest,
  googleEventIdFor,
  peekRequest,
  releaseRequest,
  reloadRequest,
  renewRequest,
  sha256Hex,
  type PeekOutcome,
} from "./scheduleRequests";
import { recordTaskNotice } from "./taskNotices";
import { validateSchedule, type ValidSchedule, type ValidationContext } from "./validate";

// ─── Answers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `errors: [{ field, code }]`: codes only, no message text (plan amendment 3; meetings-ui maps each code to its copy). */
export interface ScheduleFieldError {
  readonly field: string;
  readonly code: string;
}

/** 422 `validation` `{ field, errors }`, the shape of every schedule route. */
export const validationFailed = (errors: readonly ScheduleFieldError[]): ProblemError =>
  unprocessable("One or more fields are not valid", { field: errors[0]?.field ?? "body", errors }, "validation");

export const calendarNotAvailable = (): ProblemError =>
  unprocessable("The calendar is not available for your account", undefined, "calendar_not_available");

export const calendarRefused = (): ProblemError =>
  new ProblemError({ status: 502, code: "calendar_refused", detail: "The calendar did not accept the event. Nothing was created" });

export const calendarUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "calendar_unavailable", detail: "The calendar cannot be reached right now. Nothing was created; try again" });

export const identityUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "identity_unavailable", detail: "The people to invite could not be checked right now; try again" });

export const keyReused = (): ProblemError =>
  unprocessable("This form was already used for different details", undefined, "idempotency_key_reused");

// ─── The request ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `Idempotency-Key`: a UUID, required. Returned lower-cased, so the same key in two spellings is one key. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseIdempotencyKey(header: string | undefined): { readonly key: string } | { readonly error: ScheduleFieldError } {
  const raw = header?.trim() ?? "";
  if (raw === "") return { error: { field: "Idempotency-Key", code: "required" } };
  return UUID.test(raw) ? { key: raw.toLowerCase() } : { error: { field: "Idempotency-Key", code: "invalid" } };
}

export interface ParsedScheduleRequest {
  readonly schedule: ValidSchedule;
  readonly host: HostReference;
  readonly originTaskId: string | null;
}

const MAX_ID_LENGTH = 64;

/** One member of `host`, a trimmed text of 1 to 64 characters. */
function hostMember(raw: unknown, field: string, errors: ScheduleFieldError[]): string | null {
  if (raw === undefined || raw === null) {
    errors.push({ field, code: "required" });
    return null;
  }
  if (typeof raw !== "string") {
    errors.push({ field, code: "invalid" });
    return null;
  }
  const value = raw.trim();
  if (value === "") {
    errors.push({ field, code: "required" });
    return null;
  }
  if (value.length > MAX_ID_LENGTH) {
    errors.push({ field, code: "too_long" });
    return null;
  }
  return value;
}

/**
 * The schedule (T15, the one validator of create, add-to-calendar and change) and the two members only create has: the required
 * `host` and the optional `originTaskId`. Every invalid field is named in one pass.
 */
export function parseScheduleRequest(
  body: unknown,
  ctx: ValidationContext,
): { readonly ok: true; readonly value: ParsedScheduleRequest } | { readonly ok: false; readonly errors: ScheduleFieldError[] } {
  const checked = validateSchedule(body, ctx);
  if (checked.ok === false && checked.errors.some((e) => e.field === "body")) return { ok: false, errors: checked.errors };
  const errors: ScheduleFieldError[] = checked.ok ? [] : [...checked.errors];
  const input = body as Record<string, unknown>;

  const hostRaw = input["host"];
  let host: HostReference | null = null;
  if (hostRaw === undefined || hostRaw === null) {
    errors.push({ field: "host", code: "required" });
  } else if (typeof hostRaw !== "object" || Array.isArray(hostRaw)) {
    errors.push({ field: "host", code: "invalid" });
  } else {
    const h = hostRaw as Record<string, unknown>;
    const before = errors.length;
    const app = hostMember(h["app"], "host.app", errors);
    const entityType = hostMember(h["entityType"], "host.entityType", errors);
    const entityId = hostMember(h["entityId"], "host.entityId", errors);
    if (errors.length === before && app !== null && entityType !== null && entityId !== null) host = { app, entityType, entityId };
  }

  let originTaskId: string | null = null;
  const taskRaw = input["originTaskId"];
  if (taskRaw !== undefined && taskRaw !== null) {
    if (typeof taskRaw !== "string") errors.push({ field: "originTaskId", code: "invalid" });
    else if (taskRaw.trim() === "") errors.push({ field: "originTaskId", code: "required" });
    else if (taskRaw.trim().length > MAX_ID_LENGTH) errors.push({ field: "originTaskId", code: "too_long" });
    else originTaskId = taskRaw.trim();
  }

  if (errors.length > 0 || !checked.ok || host === null) return { ok: false, errors };
  return { ok: true, value: { schedule: checked.value, host, originTaskId } };
}

/** The canonical text a request is hashed from: the validated body, nothing resolved (a directory change is not a different request). */
function canonicalOf(request: ParsedScheduleRequest): string {
  const { schedule, host, originTaskId } = request;
  return JSON.stringify({
    host: [host.app, host.entityType, host.entityId],
    originTaskId,
    title: schedule.title,
    format: schedule.format,
    language: schedule.language,
    plannedStart: schedule.plannedStart.toISOString(),
    plannedEnd: schedule.plannedEnd.toISOString(),
    timeZone: schedule.timeZone,
    participants: schedule.participants.map((p) =>
      p.kind === "user" ? ["user", p.userId] : ["external", p.name, p.organisation, p.email.toLowerCase()],
    ),
  });
}

// ─── The invitees ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Invitee {
  readonly kind: "user" | "external";
  /** Lower-case: what is invited, and what the participant row stores. */
  readonly email: string;
  readonly userId: string | null;
  readonly name: string | null;
  readonly organisation: string | null;
}

/**
 * Every participant with the address that is invited, in the order given. An Operai user's address is the directory's, asked as the
 * caller and live; an id that is not in the active roster is 422 on `participants[i].userId` (`not_active`), the directory being down
 * is 503 (fail closed). Then the addresses are checked against each other, which the validator cannot do for an Operai user's: an
 * external's address equal to an invited colleague's (or to the organiser's own) is `duplicate` (`is_creator`) on
 * `participants[i].email`.
 */
export async function inviteesOf(schedule: ValidSchedule, authorization: string, organiserEmail: string): Promise<Invitee[]> {
  const userIds = schedule.participants.flatMap((p) => (p.kind === "user" ? [p.userId] : []));
  const found = await resolveParticipantEmails(authorization, userIds);
  if (found.status === "identity_unavailable") throw identityUnavailable();
  if (found.status === "inactive") {
    const gone = new Set(found.ids);
    const errors = schedule.participants.flatMap((p, i) =>
      p.kind === "user" && gone.has(p.userId) ? [{ field: `participants[${i}].userId`, code: "not_active" }] : [],
    );
    throw validationFailed(errors);
  }

  const errors: ScheduleFieldError[] = [];
  const taken = new Set<string>([organiserEmail]);
  const invitees: (Invitee | null)[] = schedule.participants.map(() => null);

  // Colleagues first: an external that repeats one is the one named, whichever came first in the list.
  schedule.participants.forEach((p, i) => {
    if (p.kind !== "user") return;
    const email = found.emails.get(p.userId) as string;
    const field = `participants[${i}].userId`;
    if (email === organiserEmail) errors.push({ field, code: "is_creator" });
    else if (taken.has(email)) errors.push({ field, code: "duplicate" });
    taken.add(email);
    invitees[i] = { kind: "user", email, userId: p.userId, name: null, organisation: null };
  });
  schedule.participants.forEach((p, i) => {
    if (p.kind !== "external") return;
    const email = p.email.toLowerCase();
    const field = `participants[${i}].email`;
    if (email === organiserEmail) errors.push({ field, code: "is_creator" });
    else if (taken.has(email)) errors.push({ field, code: "duplicate" });
    taken.add(email);
    invitees[i] = { kind: "external", email, userId: null, name: p.name, organisation: p.organisation };
  });
  if (errors.length > 0) throw validationFailed(errors);
  return invitees as Invitee[];
}

// ─── Google ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Anything an access session throws that is not a closed `CalendarError` is a transient failure (the access layer already does this; belt and braces). */
export const asCalendarError = (error: unknown): CalendarError => (error instanceof CalendarError ? error : new CalendarError("unavailable"));

/**
 * What an event of Operai says in its description, whoever writes it (AC-3.1, AC-3.3): the recording notice in the meeting's language
 * and the link. The suite's origin is the validated environment value, never a raw process variable. A change rewrites it too, so a
 * language change reaches the invitees.
 */
export const eventDescription = (language: "en" | "it", meetingId: string): string =>
  describe({ language, meetingId, ...(env.SUITE_PUBLIC_URL !== undefined ? { suitePublicUrl: env.SUITE_PUBLIC_URL } : {}) });

/** The event's guests: the organiser (accepted) and every invitee, externals with their `displayName`. A patch of this list REPLACES the event's guests (AC-5.5). */
export const attendeesOf = (organiserEmail: string, invitees: readonly Invitee[]): EventAttendee[] => [
  { email: organiserEmail, responseStatus: "accepted" },
  ...invitees.map((i): EventAttendee => (i.kind === "external" && i.name !== null ? { email: i.email, displayName: i.name } : { email: i.email })),
];

interface Landed {
  readonly etag: string;
  readonly updated: Date;
}

interface Claim {
  readonly requestId: string;
  readonly meetingId: string;
  readonly googleEventId: string;
  /** The lease this request wrote: every state change of the request is a compare-and-set on it. */
  readonly lease: Date;
}

/**
 * Makes the event exist in Google (inserting it, or finding the one an earlier attempt inserted) and returns its etag and `updated`.
 * Throws the answer of every failure, having left the request row in the state that failure calls for.
 */
async function landEvent(session: CalendarSession, claim: Claim, insert: InsertEventInput): Promise<Landed> {
  /** An event of this id exists and is ours and live: take it. Otherwise say why not, as an error. */
  const adopt = async (afterDuplicate: boolean): Promise<Landed> => {
    let existing;
    try {
      existing = await session.getEvent(claim.googleEventId);
    } catch (error) {
      const e = asCalendarError(error);
      if (e.isGone) {
        if (afterDuplicate) throw await burnt(claim);
        // The insert failed and the event is not there (yet): nothing proven either way, so the recovery job keeps its row.
        await releaseRequest(claim.requestId, claim.lease);
        throw calendarUnavailable();
      }
      await releaseRequest(claim.requestId, claim.lease);
      throw calendarUnavailable();
    }
    // Ours = it carries THIS request's id (plan amendment 5); the meeting id is not what decides it.
    const ours = existing.status === "confirmed" && existing.extendedProperties?.private?.["operaiRequestId"] === claim.requestId;
    if (!ours) throw await burnt(claim);
    return { etag: existing.etag, updated: new Date(existing.updated) };
  };

  try {
    const written = await session.insertEvent(insert);
    return { etag: written.etag, updated: new Date(written.updated) };
  } catch (error) {
    const e = asCalendarError(error);
    if (e.code === "not_available") {
      await deleteRequest(claim.requestId, claim.lease);
      throw calendarNotAvailable();
    }
    if (e.isDuplicate) return adopt(true);
    if (e.code === "refused" || e.code === "changed") {
      await deleteRequest(claim.requestId, claim.lease);
      throw calendarRefused();
    }
    return adopt(false);
  }
}

/**
 * The event id of this key is used up (its event was deleted, or it belongs to something else): Google never takes the same id twice,
 * so this key can make nothing. Nothing is left to clean, the request goes, and the form is asked to start over with a new key.
 */
async function burnt(claim: Claim): Promise<ProblemError> {
  await deleteRequest(claim.requestId, claim.lease);
  return keyReused();
}


// ─── The transaction ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The compare-and-set on the request's lease failed: another request owns the claim now. Nothing was written. */
class ClaimLost extends Error {
  constructor() {
    super("schedule claim lost");
    this.name = "ClaimLost";
  }
}

/** What a committed transaction tells the code after it. */
interface Committed {
  /** The `linked` host notice to deliver once, or `null` (the host takes none). */
  readonly noticeId: string | null;
  /** Operai users new to the meeting: told "added", after the commit. */
  readonly added: readonly string[];
}

interface ScheduledRows {
  readonly claim: Claim;
  readonly schedule: ValidSchedule;
  readonly host: HostReference;
  readonly creatorUserId: string;
  readonly organiserEmail: string;
  readonly landed: Landed;
}

/**
 * What a scheduled meeting has beyond the meeting and its participants, written by both paths in the same order: the `calendar_event`,
 * the `linked` host notice (`scheduled: true`) and task notice, the two reminders.
 */
async function writeScheduledRows(
  tx: Prisma.TransactionClient,
  meeting: { readonly id: string; readonly title: string; readonly startsAt: Date; readonly creatorUserId: string },
  input: ScheduledRows,
): Promise<string | null> {
  const { claim, schedule, host, creatorUserId, organiserEmail, landed } = input;
  await tx.calendarEvent.create({
    data: {
      meetingId: meeting.id,
      googleEventId: claim.googleEventId,
      organiserUserId: creatorUserId,
      organiserEmail,
      timeZone: schedule.timeZone,
      conference: schedule.format === "online",
      etag: landed.etag,
      googleUpdatedAt: landed.updated,
    },
  });

  const noticeId = await recordNotice(tx, meeting, host, { event: "linked", title: meeting.title, startsAt: meeting.startsAt, scheduled: true });
  await recordTaskNotice(tx, meeting.id, { event: "linked", plannedStart: meeting.startsAt });
  await enqueueReminders(tx, { id: meeting.id, startsAt: schedule.plannedStart, plannedEndsAt: schedule.plannedEnd });
  return noticeId;
}

interface CreateInput extends ScheduledRows {
  readonly request: ParsedScheduleRequest;
  readonly invitees: readonly Invitee[];
}

async function createRows(input: CreateInput): Promise<Committed> {
  const { claim, request, invitees, creatorUserId } = input;
  const { schedule, host, originTaskId } = request;
  return db.$transaction(async (tx) => {
    if (!(await finishRequest(tx, claim.requestId, claim.lease))) throw new ClaimLost();

    const meeting = await tx.meeting.create({
      data: {
        id: claim.meetingId,
        title: schedule.title,
        format: schedule.format,
        startsAt: schedule.plannedStart,
        plannedEndsAt: schedule.plannedEnd,
        language: schedule.language,
        // N12: a scheduled meeting is recorded with the app (consent still required to start: AC-3.4).
        source: "recorded",
        creatorUserId,
        hostApp: host.app,
        hostEntityType: host.entityType,
        hostEntityId: host.entityId,
        originTaskId,
      },
    });

    // Operai users first, then externals, each in the order given (what the list is shown in).
    for (const kind of ["user", "external"] as const) {
      for (const invitee of invitees.filter((i) => i.kind === kind)) {
        await tx.meetingParticipant.create({
          data: {
            meetingId: meeting.id,
            userId: invitee.userId,
            externalName: invitee.name,
            externalOrganisation: invitee.organisation,
            email: invitee.email,
            answer: "no_answer",
            addedBy: creatorUserId,
          },
        });
      }
    }

    const noticeId = await writeScheduledRows(tx, meeting, input);
    return { noticeId, added: invitees.flatMap((i) => (i.userId !== null ? [i.userId] : [])) };
  });
}

// ─── Add to calendar: the draft that already exists (T18, AC-7.1 to AC-7.3) ──────────────────────────────────────────

const notDraft = (): ProblemError => conflict("not_draft", "This meeting is no longer a draft, so it cannot be added to the calendar");
const alreadyScheduled = (): ProblemError => conflict("already_scheduled", "This meeting is already on the calendar");
const noHost = (): ProblemError => conflict("no_host", "Only a meeting with a host can be added to the calendar");
const meetingChanged = (): ProblemError => conflict("meeting_changed", "The meeting changed while it was being added to the calendar; check it and try again");

/** The stored facts "Add to calendar" is decided on. The order is the plan's (§ API contracts): `not_draft`, `already_scheduled`, `no_host`. */
interface Addable {
  readonly status: string;
  readonly hostApp: string | null;
  readonly calendarEvent: { readonly meetingId: string } | null;
}

function assertAddable(meeting: Addable): void {
  if (meeting.status !== "draft") throw notDraft();
  if (meeting.calendarEvent !== null) throw alreadyScheduled();
  if (meeting.hostApp === null) throw noHost();
}

export interface ParticipantRow {
  readonly id: string;
  readonly userId: string | null;
  readonly externalName: string | null;
  readonly externalOrganisation: string | null;
  /** The address that was invited, lower-case; `null` on a participant that was never invited. */
  readonly email: string | null;
}

/**
 * Makes the meeting's participants the form's list, as the invitations that went out. A colleague already on the list keeps their row; an
 * external keeps theirs when the name and organisation are the same (the address is what the form completes); every other row goes, and a
 * new one is made for every other invitee. Every row ends with the address that was invited. Returns the Operai users that are new to the
 * meeting.
 *
 * `resetAnswers: true` (Add to calendar: the event is new, nobody has answered) ends every row at `no_answer`. `false` (a change, T19:
 * Google keeps the answer of a guest that is still invited) keeps a kept row's answer, except where the invited ADDRESS of that row is a
 * different one now (the answer was the old address's).
 */
export async function reconcileParticipants(
  tx: Prisma.TransactionClient,
  meetingId: string,
  current: readonly ParticipantRow[],
  invitees: readonly Invitee[],
  actorId: string,
  resetAnswers = true,
): Promise<string[]> {
  const kept = new Map<string, Invitee>();
  const fresh: Invitee[] = [];
  const byUser = new Map(current.flatMap((r) => (r.userId !== null ? [[r.userId, r] as const] : [])));
  const externals = current.filter((r) => r.userId === null);
  for (const invitee of invitees) {
    if (invitee.kind === "user") {
      const row = invitee.userId === null ? undefined : byUser.get(invitee.userId);
      if (row) kept.set(row.id, invitee);
      else fresh.push(invitee);
      continue;
    }
    const row = externals.find((r) => !kept.has(r.id) && r.externalName === invitee.name && r.externalOrganisation === invitee.organisation);
    if (row) kept.set(row.id, invitee);
    else fresh.push(invitee);
  }

  await tx.meetingParticipant.deleteMany({ where: { meetingId, id: { notIn: [...kept.keys()] } } });
  // Cleared first, so two rows swapping addresses never meet at the unique address index.
  await tx.meetingParticipant.updateMany({ where: { meetingId, id: { in: [...kept.keys()] } }, data: { email: null } });
  const rowById = new Map(current.map((r) => [r.id, r]));
  for (const [id, invitee] of kept) {
    const reset = resetAnswers || rowById.get(id)?.email !== invitee.email;
    await tx.meetingParticipant.update({
      where: { id },
      data: { email: invitee.email, ...(reset ? { answer: "no_answer" as const, answeredAt: null } : {}) },
    });
  }
  // Operai users first, then externals, each in the order given.
  for (const kind of ["user", "external"] as const) {
    for (const invitee of fresh.filter((i) => i.kind === kind)) {
      await tx.meetingParticipant.create({
        data: {
          meetingId,
          userId: invitee.userId,
          externalName: invitee.name,
          externalOrganisation: invitee.organisation,
          email: invitee.email,
          answer: "no_answer",
          addedBy: actorId,
        },
      });
    }
  }
  return fresh.flatMap((i) => (i.userId !== null ? [i.userId] : []));
}

interface AddInput extends ScheduledRows {
  readonly invitees: readonly Invitee[];
}

/**
 * The one transaction of "Add to calendar". The meeting is LOCKED before the `calendar_event` is written (T10: two creator edits, a
 * cancel, a delete or a second add of the same draft take the same lock), and what the pre-checks read is read AGAIN under it: a meeting
 * that stopped being a hosted draft without an event since, or whose host is no longer the one verified, refuses here, which rolls the
 * transaction back and sends the caller to take the event back (`placeEvent`).
 */
async function addRows(input: AddInput): Promise<Committed> {
  const { claim, schedule, host, invitees, creatorUserId } = input;
  return db.$transaction(async (tx) => {
    if (!(await finishRequest(tx, claim.requestId, claim.lease))) throw new ClaimLost();
    await lockMeeting(tx, claim.meetingId);

    const current = await tx.meeting.findUniqueOrThrow({
      where: { id: claim.meetingId },
      select: {
        creatorUserId: true,
        status: true,
        hostApp: true,
        hostEntityType: true,
        hostEntityId: true,
        calendarEvent: { select: { meetingId: true } },
        participants: { select: { id: true, userId: true, externalName: true, externalOrganisation: true, email: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      },
    });
    assertAddable(current);
    // The host was verified, as the caller, on what the meeting had then.
    if (
      current.creatorUserId !== creatorUserId ||
      current.hostApp !== host.app ||
      current.hostEntityType !== host.entityType ||
      current.hostEntityId !== host.entityId
    ) {
      throw meetingChanged();
    }

    const meeting = await tx.meeting.update({
      where: { id: claim.meetingId },
      data: {
        title: schedule.title,
        format: schedule.format,
        language: schedule.language,
        startsAt: schedule.plannedStart,
        plannedEndsAt: schedule.plannedEnd,
      },
    });
    const added = await reconcileParticipants(tx, meeting.id, current.participants, invitees, creatorUserId);
    const noticeId = await writeScheduledRows(tx, meeting, input);
    return { noticeId, added };
  });
}

// ─── After Google ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the database says about a transaction that threw: did it commit anyway (the answer was lost), or not, or can we not tell. */
async function probeCommit(googleEventId: string): Promise<"committed" | "absent" | "unknown"> {
  try {
    return (await db.calendarEvent.findUnique({ where: { googleEventId }, select: { meetingId: true } })) ? "committed" : "absent";
  } catch {
    return "unknown";
  }
}

/**
 * The event was made and the meeting was not: take the event back (`sendUpdates=all`: the people it was sent to are told it is off).
 * Only while this request still owns its claim (renewed by compare-and-set first), so a request that took over meanwhile and is
 * about to commit never loses its event. A failed delete leaves the request pending: the recovery job repeats it.
 */
async function takeBack(session: CalendarSession, claim: Claim, now: Date): Promise<void> {
  const lease = await renewRequest(claim.requestId, claim.lease, now);
  if (lease === null) return;
  try {
    await session.deleteEvent(claim.googleEventId, "all");
  } catch (error) {
    // Already gone is as good as deleted; anything else is the recovery job's.
    if (!asCalendarError(error).isGone) {
      console.error("[calendar] schedule compensation failed, the recovery job will retry");
      await releaseRequest(claim.requestId, lease);
      return;
    }
  }
  await deleteRequest(claim.requestId, lease);
}

// ─── The use case ────────────────────────────────────────────────────────────────────────────────────────────────────

export type ScheduleOutcome =
  | { readonly kind: "created"; readonly meetingId: string }
  /** The same key and body came before and finished: the meeting it made (200). */
  | { readonly kind: "replayed"; readonly meetingId: string }
  /** The same key is being worked on by another request: 409 `schedule_in_progress`. */
  | { readonly kind: "in_progress" };

export interface CreateScheduledMeetingInput {
  /** The parsed JSON body (any value: the validator names what is wrong). */
  readonly body: unknown;
  /** The raw `Idempotency-Key` header. */
  readonly idempotencyKey: string | undefined;
  readonly caller: Pick<ViewCaller, "userId" | "authorization">;
  /** `getCalendarAccess().forRequest(c)`: the organiser is the verified JWT email, nobody else. */
  readonly session: CalendarSession;
  readonly now?: () => Date;
}

/** What an already-known key answers (peek or claim) to a create. A finished create whose meeting is gone since cannot be repeated: its event id is used up. */
async function answerKnown(outcome: PeekOutcome): Promise<ScheduleOutcome> {
  if (outcome.kind === "in_progress") return { kind: "in_progress" };
  if (outcome.kind === "reused") throw keyReused();
  const meeting = await db.meeting.findUnique({ where: { id: outcome.meetingId }, select: { id: true } });
  if (!meeting) throw keyReused();
  return { kind: "replayed", meetingId: outcome.meetingId };
}

interface Placement {
  readonly session: CalendarSession;
  readonly claim: Claim;
  readonly schedule: ValidSchedule;
  readonly invitees: readonly Invitee[];
  readonly organiserEmail: string;
  /** The person who asked: the "added" notifications name them, and nobody else. */
  readonly actorId: string;
  readonly clock: () => Date;
  /** Writes the rows in ONE transaction (it throws `ClaimLost` when the claim is no longer this request's). */
  readonly commit: (landed: Landed) => Promise<Committed>;
  /** Told "added" if the transaction committed but its answer was lost, so what it computed is not known. */
  readonly addedIfUnknown: readonly string[];
}

/**
 * Steps 4 to 7 of the plan, the same for both entry points: Google first, then the one transaction, compensation if it fails, and the
 * best-effort after-commit work. `placement.claim.meetingId` is the meeting the event is FOR (the claim's own for a create; the one that
 * exists for "Add to calendar").
 */
async function placeEvent(placement: Placement): Promise<ScheduleOutcome> {
  const { session, claim, schedule, invitees, organiserEmail, actorId, clock } = placement;

  const landed = await landEvent(session, claim, {
    id: claim.googleEventId,
    summary: schedule.title,
    // The recording notice in the meeting's language and the link: nothing else of the meeting (AC-3.1, AC-3.3).
    description: eventDescription(schedule.language, claim.meetingId),
    start: { dateTime: schedule.plannedStart.toISOString(), timeZone: schedule.timeZone },
    end: { dateTime: schedule.plannedEnd.toISOString(), timeZone: schedule.timeZone },
    attendees: attendeesOf(organiserEmail, invitees),
    guestsCanInviteOthers: false,
    guestsCanModify: false,
    // `operaiRequestId` names this request's insert (the 409 resume check and the recovery job decide "ours" on it); `operaiMeetingId`
    // is the meeting the event is for, which the sync keeps using.
    extendedProperties: { private: { operaiMeetingId: claim.meetingId, operaiRequestId: claim.requestId } },
    // `online` only (AC-1.7): the request id makes a repeated insert or patch never a second Meet.
    ...(schedule.format === "online" ? { conference: { requestId: `${claim.meetingId}-0`, type: "hangoutsMeet" as const } } : {}),
    sendUpdates: "all",
  });

  // The one transaction.
  let committed: Committed;
  try {
    committed = await placement.commit(landed);
  } catch (error) {
    if (error instanceof ClaimLost) {
      // Another request owns this create now (it resumed after our lease ran out): its event is the event. Touch nothing in Google.
      const row = await reloadRequest(claim.requestId).catch(() => null);
      if (row?.state === "done") return { kind: "replayed", meetingId: claim.meetingId };
      if (row?.state === "pending") return { kind: "in_progress" };
      throw calendarUnavailable();
    }
    if (error instanceof ProblemError) {
      // A rule of the meeting, checked under its lock, refused after Google accepted: the transaction rolled back, so the event is an
      // orphan. Take it back (only while the claim is ours), then say the rule.
      await takeBack(session, claim, clock());
      throw error;
    }
    // Did it commit after all (the answer was lost)? Only if it did not is the event an orphan.
    console.error("[calendar] schedule transaction failed");
    const state = await probeCommit(claim.googleEventId);
    if (state === "absent") {
      await takeBack(session, claim, clock());
      throw calendarUnavailable();
    }
    if (state === "unknown") throw calendarUnavailable();
    const notice = await db.hostNotice
      .findFirst({ where: { meetingId: claim.meetingId, event: "linked" }, orderBy: { seq: "desc" }, select: { id: true } })
      .catch(() => null);
    committed = { noticeId: notice?.id ?? null, added: placement.addedIfUnknown };
  }

  // After the commit, best effort: the meeting exists whatever happens below.
  await deliverNotices([committed.noticeId]);
  if (committed.added.length > 0) {
    announce({ kind: "participant_added", meetingId: claim.meetingId, meetingTitle: schedule.title, actorId, recipientIds: [...committed.added] });
  }
  try {
    await wakeSingleton("calendar_channels");
  } catch {
    // The hourly channel cycle makes the organiser's watch channel anyway.
    console.warn("[calendar] channel wake-up failed after scheduling");
  }
  return { kind: "created", meetingId: claim.meetingId };
}

export async function createScheduledMeeting(input: CreateScheduledMeetingInput): Promise<ScheduleOutcome> {
  const clock = input.now ?? (() => new Date());
  const { caller, session } = input;

  // 1. Everything that needs no one else: the key, the body, the caller's calendar.
  const keyed = parseIdempotencyKey(input.idempotencyKey);
  const parsed = parseScheduleRequest(input.body, { now: clock, creatorUserId: caller.userId });
  const errors = [...("error" in keyed ? [keyed.error] : []), ...(parsed.ok ? [] : parsed.errors)];
  if (errors.length > 0 || "error" in keyed || !parsed.ok) throw validationFailed(errors);
  const key = keyed.key;
  const request = parsed.value;

  // AC-1.9: an address outside the domains has no calendar to act on. No row, no network call.
  if (!session.inDomain) throw calendarNotAvailable();

  const hash = sha256Hex(canonicalOf(request));
  const known = await peekRequest(caller.userId, key, hash, clock());
  if (known) return answerKnown(known);

  // 2. As the caller, fail closed, before anything is written (AC-1.2, AC-1.8, AC-2.1).
  await verifyHostReference(request.host, caller.authorization);
  if (request.originTaskId !== null) await verifyOriginTask(request.originTaskId, request.host, caller.authorization);
  const organiserEmail = session.email;
  const invitees = await inviteesOf(request.schedule, caller.authorization, organiserEmail);

  // 3. The claim: the ids that make a repeat the same create.
  const claimed = await claimRequest({
    creatorUserId: caller.userId,
    idempotencyKey: key,
    requestHash: hash,
    organiserEmail,
    payload: {
      request: JSON.parse(canonicalOf(request)) as Prisma.InputJsonObject,
      invitees: invitees.map((i) => ({ kind: i.kind, email: i.email })),
    },
    now: clock(),
  });
  if (claimed.kind !== "claimed") return answerKnown(claimed);
  const claim: Claim = {
    requestId: claimed.request.id,
    meetingId: claimed.request.meetingId,
    googleEventId: claimed.request.googleEventId,
    lease: claimed.lease,
  };

  // 4 to 7. Google first, the transaction, the rest.
  return placeEvent({
    session,
    claim,
    schedule: request.schedule,
    invitees,
    organiserEmail,
    actorId: caller.userId,
    clock,
    commit: (landed) => createRows({ claim, request, invitees, creatorUserId: caller.userId, organiserEmail, landed, schedule: request.schedule, host: request.host }),
    addedIfUnknown: invitees.flatMap((i) => (i.userId !== null ? [i.userId] : [])),
  });
}

// ─── Add to calendar ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface AddToCalendarInput extends CreateScheduledMeetingInput {
  /** The meeting of the route. The route has already opened it for the caller and applied creator control (404, 403 `creator_only` / `frozen`). */
  readonly meetingId: string;
}

/**
 * What a canonical text is hashed from for "Add to calendar": the meeting's id and the form's values. The host is the meeting's own, so
 * it is not a field of the request. Different from a create's text (`addTo` against `host`), so a key used for one is `idempotency_key_reused` for the other.
 */
function canonicalOfAdd(meetingId: string, schedule: ValidSchedule): string {
  return JSON.stringify({
    addTo: meetingId,
    title: schedule.title,
    format: schedule.format,
    language: schedule.language,
    plannedStart: schedule.plannedStart.toISOString(),
    plannedEnd: schedule.plannedEnd.toISOString(),
    timeZone: schedule.timeZone,
    participants: schedule.participants.map((p) =>
      p.kind === "user" ? ["user", p.userId] : ["external", p.name, p.organisation, p.email.toLowerCase()],
    ),
  });
}

/**
 * A known key of "Add to calendar". The request row's `meetingId` is the route's meeting, but nothing is decided from it: a finished
 * request is answered with the route's meeting only while that meeting still has the event this key made.
 */
async function answerKnownAdd(outcome: PeekOutcome, meetingId: string, googleEventId: string): Promise<ScheduleOutcome> {
  if (outcome.kind === "in_progress") return { kind: "in_progress" };
  if (outcome.kind === "reused") throw keyReused();
  const event = await db.calendarEvent.findUnique({ where: { meetingId }, select: { googleEventId: true } });
  if (event?.googleEventId !== googleEventId) throw keyReused();
  return { kind: "replayed", meetingId };
}

/**
 * `POST /meetings/{id}/schedule`: the draft the creator already has gets its calendar event (US-7). The create path of `POST
 * /meetings/schedule` with the meeting's id: the same validator, key, claim, Google-first insert, compensation and notices. The form
 * is the whole schedule (the meeting's host stays, and is verified again as the caller), and its participant list replaces the meeting's.
 *
 * Refused before any Google call: 422 (key and fields, the externals' addresses among them, AC-7.3), 409 `not_draft`, `already_scheduled`
 * or `no_host` (AC-7.2), the host and the directory as for a create. A repeat of a finished add is answered before the state is judged:
 * the meeting IS scheduled by then.
 */
export async function addMeetingToCalendar(input: AddToCalendarInput): Promise<ScheduleOutcome> {
  const clock = input.now ?? (() => new Date());
  const { caller, session, meetingId } = input;

  // 1. The key and the form (the one validator), the caller's calendar.
  const keyed = parseIdempotencyKey(input.idempotencyKey);
  const checked = validateSchedule(input.body, { now: clock, creatorUserId: caller.userId });
  const errors = [...("error" in keyed ? [keyed.error] : []), ...(checked.ok ? [] : checked.errors)];
  if (errors.length > 0 || "error" in keyed || !checked.ok) throw validationFailed(errors);
  const key = keyed.key;
  const schedule = checked.value;

  // AC-1.9: an address outside the domains has no calendar to act on. No row, no network call.
  if (!session.inDomain) throw calendarNotAvailable();

  const googleEventId = googleEventIdFor(caller.userId, key);
  const hash = sha256Hex(canonicalOfAdd(meetingId, schedule));
  const known = await peekRequest(caller.userId, key, hash, clock());
  if (known) return answerKnownAdd(known, meetingId, googleEventId);

  // 2. What the meeting is now (AC-7.2), then, as the caller and fail closed, the host and the invitees. Nothing has been written.
  const stored = await db.meeting.findUnique({
    where: { id: meetingId },
    select: { status: true, hostApp: true, hostEntityType: true, hostEntityId: true, originTaskId: true, calendarEvent: { select: { meetingId: true } } },
  });
  if (!stored) throw meetingNotFound();
  assertAddable(stored);
  const host: HostReference = { app: stored.hostApp as string, entityType: stored.hostEntityType as string, entityId: stored.hostEntityId as string };
  await verifyHostReference(host, caller.authorization);
  if (stored.originTaskId !== null) await verifyOriginTask(stored.originTaskId, host, caller.authorization);
  const organiserEmail = session.email;
  const invitees = await inviteesOf(schedule, caller.authorization, organiserEmail);

  // 3. The claim. The request stores the REAL meeting id; what the recovery job decides on is the request's own id on the event and the
  // `calendar_event` row of this event id (plan amendment 5), so a request left pending is taken back whatever the meeting is.
  const claimed = await claimRequest({
    creatorUserId: caller.userId,
    idempotencyKey: key,
    requestHash: hash,
    organiserEmail,
    meetingId,
    payload: {
      request: JSON.parse(canonicalOfAdd(meetingId, schedule)) as Prisma.InputJsonObject,
      invitees: invitees.map((i) => ({ kind: i.kind, email: i.email })),
    },
    now: clock(),
  });
  if (claimed.kind !== "claimed") return answerKnownAdd(claimed, meetingId, googleEventId);
  // The event is FOR the meeting that exists (its description, its `operaiMeetingId`, its Meet request); `claimed.request.meetingId` is it.
  const claim: Claim = { requestId: claimed.request.id, meetingId, googleEventId: claimed.request.googleEventId, lease: claimed.lease };

  // 4 to 7. Google first, the transaction under the meeting's lock, the rest.
  return placeEvent({
    session,
    claim,
    schedule,
    invitees,
    organiserEmail,
    actorId: caller.userId,
    clock,
    commit: (landed) => addRows({ claim, schedule, host, invitees, creatorUserId: caller.userId, organiserEmail, landed }),
    addedIfUnknown: [],
  });
}

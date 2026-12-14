/**
 * Create, read and edit a meeting (specs/20261104-meetings plan.md § API contracts → Meetings;
 * AC-1.1 to AC-1.8, AC-2.3, AC-3.5, AC-11.6).
 *
 *   POST  /meetings        `meetings:access`. A host reference is verified AS THE CALLER
 *                          (`hosts/reference.ts`) before anything is written, and a linked
 *                          host that takes notices is told in the same transaction's outbox.
 *   GET   /meetings/:id    visibility only (creator, participant, host reader); never
 *                          depends on `auth` being up (AC-10.6).
 *   PATCH /meetings/:id    creator control: title, date-time, format, language, source.
 *                          The language locks once processing has started (AC-1.8); the
 *                          source locks once audio, a chunk or text exists, NOT on consent
 *                          (G1): a draft may switch between recorded and uploaded keeping
 *                          its attestation, and switching to `text` clears it.
 *
 * A scheduled meeting (one with a calendar event, specs/20261126-meeting-scheduling) changes the rules of PATCH:
 * its `host` is never touched (409 `scheduled_host_locked`, AC-4.8); while it is a `draft` its title, time, format and
 * language belong to `PATCH /meetings/{id}/schedule` (409 `use_schedule`, AC-4.5); once it left `draft` the title is
 * still the creator's to change and changes nothing in Google (AC-4.6), the planned time is not (409 `not_draft`).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { MEETINGS_ACCESS, capability, selfScoped } from "../auth/guards";
import type { AuthzVariables } from "../auth/authz.middleware";
import { db } from "../lib/db";
import type { Prisma } from "../lib/generated/prisma/client";
import { IdParams, commonErrors } from "../lib/http";
import { conflict, unprocessable, validationHook } from "../lib/problem";
import { AgendaPointInput, createAgenda, tooManyPoints } from "../agenda/agenda.routes";
import { announce } from "../lib/notify";
import { MAX_AGENDA_POINTS } from "../templates/builtin";
import { verifyHostReference, type HostReference } from "../hosts/reference";
import { deliverNotices, recordNotice } from "../hosts/notices";
import { hostRegistry } from "../hosts/registry";
import { readHoursFacts, recordHoursNotice } from "../hours/record";
import { callerOf, creatorControl } from "./caller";
import { lockMeeting } from "./lock";
import { assertNotCancelled } from "./cancelledGuard";
import { createParticipants, prepareParticipants } from "./participants.routes";
import {
  HostRefSchema,
  InstantSchema,
  MEETING_FORMATS,
  MEETING_LANGUAGES,
  MEETING_SOURCES,
  MeetingSchema,
  ParticipantEntry,
  TitleSchema,
} from "./schemas";
import { loadMeetingView, scheduleEtag, scheduleStateOf, scheduledHostLocked, useSchedule } from "./view";
import { assertCreatorControl, meetingNotFound, openMeeting } from "./visibility";

const CreateBody = z.object({
  title: TitleSchema,
  format: z.enum(MEETING_FORMATS),
  startsAt: InstantSchema.optional(),
  language: z.enum(MEETING_LANGUAGES),
  source: z.enum(MEETING_SOURCES),
  host: HostRefSchema.optional(),
  /** The agenda's first points (optional); afterwards it is edited through `/meetings/:id/agenda`. */
  agenda: z.array(AgendaPointInput).optional(),
  /** The first participants (optional); afterwards `PUT /meetings/:id/participants`. An external may carry an `email` (AC-2.4). */
  participants: z.array(ParticipantEntry).optional(),
});

const PatchBody = z.object({
  title: TitleSchema.optional(),
  startsAt: InstantSchema.optional(),
  format: z.enum(MEETING_FORMATS).optional(),
  language: z.enum(MEETING_LANGUAGES).optional(),
  source: z.enum(MEETING_SOURCES).optional(),
  /** An entity to link (or relink) to; `null` removes the link (AC-1.7). */
  host: HostRefSchema.nullable().optional(),
  hostVisible: z.boolean().optional(),
});

const createMeeting = createRoute({
  method: "post",
  path: "/meetings",
  tags: ["Meetings"],
  summary: "Create a meeting (meetings:access)",
  middleware: capability(MEETINGS_ACCESS),
  request: { body: { content: { "application/json": { schema: CreateBody } }, required: true } },
  responses: {
    201: { description: "The meeting", content: { "application/json": { schema: MeetingSchema } } },
    401: commonErrors[401],
    403: commonErrors[403],
    422: { description: "An invalid field (an invalid address is `validation` naming `participants[i].email`), too_many_participants, participant_not_active, host_not_registered or host_entity_not_found" },
    503: { description: "host_unavailable, identity_unavailable, or auth is unavailable" },
  },
});

const getMeeting = createRoute({
  method: "get",
  path: "/meetings/{id}",
  tags: ["Meetings"],
  summary: "A meeting the caller may open",
  middleware: selfScoped,
  request: { params: IdParams },
  responses: {
    200: { description: "The meeting", content: { "application/json": { schema: MeetingSchema } } },
    401: commonErrors[401],
    404: { description: "Not found (identical for a meeting the caller may not open)" },
  },
});

const patchMeeting = createRoute({
  method: "patch",
  path: "/meetings/{id}",
  tags: ["Meetings"],
  summary: "Edit a meeting (creator control)",
  middleware: creatorControl,
  request: { params: IdParams, body: { content: { "application/json": { schema: PatchBody } }, required: true } },
  responses: {
    200: { description: "The meeting", content: { "application/json": { schema: MeetingSchema } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Not found" },
    409: { description: "language_locked, source_locked, meeting_cancelled; on a scheduled meeting use_schedule, scheduled_host_locked or not_draft" },
    422: commonErrors[422],
    503: commonErrors[503],
  },
});

export const coreRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

coreRouter.openapi(createMeeting, async (c) => {
  const body = c.req.valid("json");
  const caller = callerOf(c);

  if ((body.agenda?.length ?? 0) > MAX_AGENDA_POINTS) throw tooManyPoints();
  // The list is checked first (its addresses are local; its users are asked of `auth` live and fail closed).
  const people = body.participants ? await prepareParticipants(body.participants, caller.authorization) : null;
  // Verified before anything is written, as the caller; fails closed (AC-1.5, AC-1.6, AC-11.6).
  if (body.host) await verifyHostReference(body.host, caller.authorization);

  const { id, title, noticeId } = await db.$transaction(async (tx) => {
    const meeting = await tx.meeting.create({
      data: {
        title: body.title,
        format: body.format,
        startsAt: body.startsAt ? new Date(body.startsAt) : new Date(),
        language: body.language,
        source: body.source,
        creatorUserId: caller.userId,
        ...(body.host ? { hostApp: body.host.app, hostEntityType: body.host.entityType, hostEntityId: body.host.entityId } : {}),
      },
    });
    await createAgenda(tx, meeting.id, body.agenda ?? []);
    if (people) await createParticipants(tx, meeting.id, people, caller.userId);
    const noticeId = body.host
      ? await recordNotice(tx, meeting, { app: body.host.app, entityType: body.host.entityType, entityId: body.host.entityId }, { event: "linked", title: meeting.title, startsAt: meeting.startsAt })
      : null;
    return { id: meeting.id, title: meeting.title, noticeId };
  });

  // One awaited attempt; whatever happens the meeting exists (AC-11.9).
  await deliverNotices([noticeId]);
  // As `PUT /meetings/:id/participants`: after the commit, best effort, never awaited (AC-12.3).
  const added = (people?.userIds ?? []).filter((u) => u !== caller.userId);
  if (added.length > 0) announce({ kind: "participant_added", meetingId: id, meetingTitle: title, actorId: caller.userId, recipientIds: added });
  const view = await loadMeetingView(id, caller, new Date());
  return c.json(view, 201, scheduleEtag(view));
});

coreRouter.openapi(getMeeting, async (c) => {
  const { id } = c.req.valid("param");
  const view = await loadMeetingView(id, callerOf(c), new Date());
  return c.json(view, 200, scheduleEtag(view));
});

const sameHostRef = (a: HostReference | null, b: HostReference | null): boolean =>
  a === null || b === null ? a === b : a.app === b.app && a.entityType === b.entityType && a.entityId === b.entityId;

/** Whether `target` is the entity the (visibility view of the) meeting is already linked to. */
const sameHost = (
  meeting: { hostApp: string | null; hostEntityType: string | null; hostEntityId: string | null },
  target: HostReference,
): boolean => meeting.hostApp === target.app && meeting.hostEntityType === target.entityType && meeting.hostEntityId === target.entityId;

const hostTarget = (ref: HostReference) => ({ app: ref.app, entityType: ref.entityType, entityId: ref.entityId });
const registryGet = (ref: HostReference) => hostRegistry().get(ref.app, ref.entityType);

/** G1: the source is locked once the meeting left `draft` or any audio, chunk or text exists. Mirrors `can.changeSource`. */
async function sourceIsLocked(tx: Prisma.TransactionClient, meeting: { id: string; status: string; audioKey: string | null; audioCreatedAt: Date | null }): Promise<boolean> {
  if (meeting.status !== "draft" || meeting.audioKey !== null || meeting.audioCreatedAt !== null) return true;
  const [chunks, segments] = await Promise.all([
    tx.recordingChunk.count({ where: { meetingId: meeting.id } }),
    tx.transcriptSegment.count({ where: { meetingId: meeting.id } }),
  ]);
  return chunks > 0 || segments > 0;
}

type PatchInput = z.infer<typeof PatchBody>;

/**
 * What a scheduled meeting's `PATCH` refuses (AC-4.5, AC-4.6, AC-4.8); an unscheduled meeting is not touched. `host` is refused
 * whatever its value and whatever the status: a scheduled meeting leaves its host only by being cancelled or deleted. While a
 * `draft`, a title, time, format or language in the body is refused as sent (a form sends the schedule route what it changes,
 * never this one). Past `draft` only the title stays open: a time that differs is refused (`startsAt` is null for the early,
 * lock-free look, which has not read it).
 */
function assertScheduledRules(body: PatchInput, state: { scheduled: boolean; status: string }, startsAt: Date | null): void {
  if (!state.scheduled) return;
  if (body.host !== undefined) throw scheduledHostLocked();
  if (state.status === "draft") {
    if (body.title !== undefined || body.startsAt !== undefined || body.format !== undefined || body.language !== undefined) throw useSchedule();
  } else if (body.startsAt !== undefined && startsAt !== null && new Date(body.startsAt).getTime() !== startsAt.getTime()) {
    throw conflict("not_draft", "The planned time of a meeting that left draft can no longer be changed");
  }
}

coreRouter.openapi(patchMeeting, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const caller = callerOf(c);
  const { meeting: visible, role } = await openMeeting(id, caller);
  await assertCreatorControl(role, caller, visible.creatorUserId);
  await assertNotCancelled(db, id);
  // Refused before anything is asked of a host or an identity service; read again under the lock below.
  const early = await scheduleStateOf(db, id);
  if (early) assertScheduledRules(body, early, null);

  // A new target is verified AS THE CREATOR, over the network and so BEFORE the transaction (AC-1.7).
  // Naming the entity it is already on is no change and asks nobody.
  const target = body.host ?? null;
  const verified =
    target && !sameHost(visible, target) ? await verifyHostReference(target, caller.authorization) : null;

  const noticeIds: (string | null)[] = [];
  await db.$transaction(async (tx) => {
    await lockMeeting(tx, id);
    await assertNotCancelled(tx, id);
    const row = await tx.meeting.findUnique({ where: { id } });
    if (!row) throw meetingNotFound();
    assertScheduledRules(body, { scheduled: (await scheduleStateOf(tx, id))?.scheduled ?? false, status: row.status }, row.startsAt);
    // A new `startsAt` is a hours fact: what hours-api builds entries from is announced in this transaction (specs/20261112-meeting-hours T9).
    const hoursBefore = await readHoursFacts(tx, id);

    const data: Prisma.MeetingUpdateInput = {};
    const titleChanged = body.title !== undefined && body.title !== row.title;
    const startsAtChanged = body.startsAt !== undefined && new Date(body.startsAt).getTime() !== row.startsAt.getTime();
    if (titleChanged) data.title = body.title!;
    if (body.format !== undefined && body.format !== row.format) data.format = body.format;
    if (startsAtChanged) data.startsAt = new Date(body.startsAt!);

    if (body.language !== undefined && body.language !== row.language) {
      if (row.processingStartedAt !== null) throw conflict("language_locked", "The language cannot change once processing has started");
      data.language = body.language;
    }

    if (body.source !== undefined && body.source !== row.source) {
      if (await sourceIsLocked(tx, row)) throw conflict("source_locked", "The source cannot change once audio, a recording or text exists");
      data.source = body.source;
      // A pasted text carries no consent attestation (G1, AC-3.4); recorded <-> uploaded keeps it.
      if (body.source === "text") {
        data.consentUserId = null;
        data.consentAt = null;
        data.consentNoticeVersion = null;
      }
    }

    // ── the link and who may read through it ────────────────────────────────
    const current: HostReference | null =
      row.hostApp !== null && row.hostEntityType !== null && row.hostEntityId !== null
        ? { app: row.hostApp, entityType: row.hostEntityType, entityId: row.hostEntityId }
        : null;
    const hostChange = body.host !== undefined && !sameHostRef(current, target);
    // Linking needs a verified target; the one thing that can be missing is a link that changed since we looked.
    if (hostChange && target && !verified) throw conflict("host_changed", "The link changed while you were editing it; reload and try again");
    const next = hostChange ? target : current;

    let hostVisible = body.hostVisible ?? row.hostVisible;
    const offers = next ? (verified?.definition ?? registryGet(next))?.offersHostVisible === true : false;
    if (!offers) {
      // A standalone meeting, or a host that does not offer it, has no one to share with (AC-5.5).
      if (body.hostVisible === true) throw unprocessable("This meeting cannot be made visible through its host", { field: "hostVisible" }, "host_visible_unavailable");
      hostVisible = false;
    }
    if (hostVisible !== row.hostVisible) data.hostVisible = hostVisible;
    if (hostChange) {
      data.hostApp = next?.app ?? null;
      data.hostEntityType = next?.entityType ?? null;
      data.hostEntityId = next?.entityId ?? null;
    }

    // ── what the hosts must be told (AC-11.8): nothing for a change they cannot see ──
    const title = titleChanged ? body.title! : row.title;
    const startsAt = startsAtChanged ? new Date(body.startsAt!) : row.startsAt;
    const subject = { id, creatorUserId: row.creatorUserId };
    if (hostChange) {
      if (current) noticeIds.push(await recordNotice(tx, subject, hostTarget(current), { event: "unlinked" }));
      if (next) noticeIds.push(await recordNotice(tx, subject, hostTarget(next), { event: "linked", title, startsAt }));
    } else if (current && (titleChanged || startsAtChanged)) {
      noticeIds.push(await recordNotice(tx, subject, hostTarget(current), { event: "changed", title, startsAt }));
    }

    if (Object.keys(data).length > 0) await tx.meeting.update({ where: { id }, data });
    await recordHoursNotice(tx, id, { before: hoursBefore });
  });

  // One awaited attempt, in seq order; the change stands whatever the host says (AC-11.9).
  await deliverNotices(noticeIds);
  const view = await loadMeetingView(id, caller, new Date());
  return c.json(view, 200, scheduleEtag(view));
});

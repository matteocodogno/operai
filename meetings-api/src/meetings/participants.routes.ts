/**
 * `PUT /meetings/:id/participants` (specs/20261104-meetings plan.md § API contracts → Meetings;
 * AC-5.1, AC-5.4, AC-5.9, AC-5.10, AC-12.1). Creator control. A full replace of the list:
 * up to 30 entries, each an active Operai user (checked LIVE and fail closed: an identity
 * outage is a 503, never "assume active") or an external with a name and an optional
 * organisation. Externals are not accounts: they are never notified and can open nothing.
 *
 * A participant who stays keeps their row, so the speaker labels pointing at them survive a
 * re-save. Every Operai user who is NEW to the list (and is not the actor) is told once,
 * after the commit, best effort (AC-5.9).
 *
 * An external may also carry an `email` (specs/20261126-meeting-scheduling AC-2.4, AC-2.5): optional here, stored
 * lower-case, a bad one a 422 naming `participants[i].email`. On a scheduled meeting that is still a `draft` the list
 * belongs to the schedule (409 `use_schedule`, AC-4.5): changing it must also change the calendar event.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../auth/authz.middleware";
import { db } from "../lib/db";
import type { Prisma } from "../lib/generated/prisma/client";
import { IdParams, commonErrors } from "../lib/http";
import { requireIdentities } from "../lib/identities";
import { announce } from "../lib/notify";
import { readHoursFacts, recordHoursNotice } from "../hours/record";
import { unprocessable, validationHook } from "../lib/problem";
import { callerOf, creatorControl } from "./caller";
import { lockMeeting } from "./lock";
import { assertNotCancelled } from "./cancelledGuard";
import { MAX_PARTICIPANTS, MeetingSchema, ParticipantEntry, addressesRefused, externalEmails, type ParticipantEntryInput } from "./schemas";
import { loadMeetingView, scheduleEtag, scheduleStateOf, useSchedule } from "./view";
import { assertCreatorControl, openMeeting } from "./visibility";

export { MAX_PARTICIPANTS };

const Body = z.object({ participants: z.array(ParticipantEntry) });

const putParticipants = createRoute({
  method: "put",
  path: "/meetings/{id}/participants",
  tags: ["Meetings"],
  summary: "Replace the participants (creator control)",
  middleware: creatorControl,
  request: { params: IdParams, body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: {
    200: { description: "The meeting", content: { "application/json": { schema: MeetingSchema } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Not found" },
    409: { description: "meeting_cancelled, or use_schedule (a scheduled draft's participants change through its schedule)" },
    422: { description: "An invalid entry or email (`validation`, `participants[i].email`), too_many_participants or participant_not_active { index }" },
    503: { description: "identity_unavailable, or auth is unavailable" },
  },
});

export interface PreparedExternal {
  readonly name: string;
  readonly organisation: string | null;
  /** Lower-case, or null when none was given. */
  readonly email: string | null;
  /** Its position in the list as sent, for naming a field. */
  readonly index: number;
}

export interface PreparedParticipants {
  /** Distinct Operai user ids, in the order given. */
  readonly userIds: string[];
  readonly externals: PreparedExternal[];
}

/**
 * The checks of a participant list that need no meeting (shared by `POST /meetings` and this route): the cap (A2), every
 * address at once, then each Operai user LIVE and fail closed (an identity outage is a 503, never "assume active").
 */
export async function prepareParticipants(participants: readonly ParticipantEntryInput[], authorization: string): Promise<PreparedParticipants> {
  if (participants.length > MAX_PARTICIPANTS) {
    throw unprocessable(`A meeting has at most ${MAX_PARTICIPANTS} participants`, { field: "participants" }, "too_many_participants");
  }
  const { emails, errors } = externalEmails(participants);
  if (errors.length > 0) throw addressesRefused(errors);

  // Live and fail closed (AC-5.1, ADR 20260807-live-identity-resolution-by-id-fail-soft): an inactive or unknown user is refused by position.
  const userIds = [...new Set(participants.flatMap((p) => (p.userId !== undefined ? [p.userId] : [])))];
  if (userIds.length > 0) {
    const found = await requireIdentities(authorization, userIds);
    const index = participants.findIndex((p) => p.userId !== undefined && found.get(p.userId)?.status !== "active");
    if (index >= 0) {
      throw unprocessable("This person is not an active Operai user", { field: `participants.${index}`, index }, "participant_not_active");
    }
  }
  const externals = participants.flatMap((p, index) =>
    p.name !== undefined ? [{ name: p.name, organisation: p.organisation?.trim() || null, email: emails[index] ?? null, index }] : [],
  );
  return { userIds, externals };
}

/** The participants of a meeting being created: Operai users first, then externals, each in the order given. */
export async function createParticipants(tx: Prisma.TransactionClient, meetingId: string, prepared: PreparedParticipants, actorId: string): Promise<void> {
  for (const userId of prepared.userIds) await tx.meetingParticipant.create({ data: { meetingId, userId, addedBy: actorId } });
  for (const e of prepared.externals) {
    await tx.meetingParticipant.create({
      data: { meetingId, externalName: e.name, externalOrganisation: e.organisation, email: e.email, addedBy: actorId },
    });
  }
}

export const participantsRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

participantsRouter.openapi(putParticipants, async (c) => {
  const { id } = c.req.valid("param");
  const { participants } = c.req.valid("json");
  const caller = callerOf(c);
  const { meeting, role } = await openMeeting(id, caller);
  await assertCreatorControl(role, caller, meeting.creatorUserId);
  await assertNotCancelled(db, id);

  // Before any lookup: a scheduled draft's list is the schedule's (read again under the lock below).
  const scheduledDraft = async (client: Pick<Prisma.TransactionClient, "meeting">): Promise<boolean> => {
    const state = await scheduleStateOf(client, id);
    return state !== null && state.scheduled && state.status === "draft";
  };
  if (await scheduledDraft(db)) throw useSchedule();

  const { userIds, externals } = await prepareParticipants(participants, caller.authorization);

  const { title, added } = await db.$transaction(async (tx) => {
    await lockMeeting(tx, id);
    await assertNotCancelled(tx, id);
    if (await scheduledDraft(tx)) throw useSchedule();
    // The set of Operai participants is a hours fact (each gets an entry, a removed one loses it): a change is announced in this transaction.
    const hoursBefore = await readHoursFacts(tx, id);
    const current = await tx.meetingParticipant.findMany({ where: { meetingId: id }, orderBy: { createdAt: "asc" } });
    const wanted = new Set(userIds);
    const have = new Set(current.flatMap((p) => (p.userId !== null ? [p.userId] : [])));

    // Externals match by name, organisation and address, one for one, so a re-save keeps their rows; one whose address alone
    // changed keeps its row too (its speaker labels survive a corrected address).
    const unmatched = [...externals];
    const keep = new Set<string>();
    for (const row of current) {
      if (row.userId !== null) {
        if (wanted.has(row.userId)) keep.add(row.id);
        continue;
      }
      const at = unmatched.findIndex((e) => e.name === row.externalName && e.organisation === row.externalOrganisation && e.email === row.email);
      if (at >= 0) {
        unmatched.splice(at, 1);
        keep.add(row.id);
      }
    }
    const readdressed: { id: string; email: string | null; index: number }[] = [];
    for (const row of current) {
      if (row.userId !== null || keep.has(row.id)) continue;
      const at = unmatched.findIndex((e) => e.name === row.externalName && e.organisation === row.externalOrganisation);
      if (at >= 0) {
        readdressed.push({ id: row.id, email: unmatched[at]!.email, index: unmatched[at]!.index });
        unmatched.splice(at, 1);
        keep.add(row.id);
      }
    }
    await tx.meetingParticipant.deleteMany({ where: { meetingId: id, id: { notIn: [...keep] } } });

    // The unique address index spans the whole meeting: an Operai user's snapshot address counts too (the entries among
    // themselves are already distinct). Said as the field it is, not as a 500.
    const taken = new Set(current.filter((r) => keep.has(r.id) && !readdressed.some((x) => x.id === r.id) && r.email !== null).map((r) => r.email!));
    const clashes = [...readdressed, ...unmatched]
      .filter((e) => e.email !== null && taken.has(e.email))
      .map((e) => ({ field: `participants[${e.index}].email`, code: "duplicate" as const }));
    if (clashes.length > 0) throw addressesRefused(clashes);

    // In the order given, one at a time: `createdAt` is what the list is shown in.
    for (const userId of userIds) {
      if (!have.has(userId)) await tx.meetingParticipant.create({ data: { meetingId: id, userId, addedBy: caller.userId } });
    }
    // Cleared first, so two rows swapping addresses never meet at the unique index.
    await tx.meetingParticipant.updateMany({ where: { id: { in: readdressed.map((r) => r.id) } }, data: { email: null } });
    for (const r of readdressed) await tx.meetingParticipant.update({ where: { id: r.id }, data: { email: r.email } });
    for (const e of unmatched) {
      await tx.meetingParticipant.create({
        data: { meetingId: id, externalName: e.name, externalOrganisation: e.organisation, email: e.email, addedBy: caller.userId },
      });
    }

    await recordHoursNotice(tx, id, { before: hoursBefore });

    const row = await tx.meeting.findUniqueOrThrow({ where: { id }, select: { title: true } });
    return { title: row.title, added: userIds.filter((u) => !have.has(u) && u !== caller.userId) };
  });

  // After the commit, best effort, never awaited (AC-12.3).
  if (added.length > 0) {
    announce({ kind: "participant_added", meetingId: id, meetingTitle: title, actorId: caller.userId, recipientIds: added });
  }
  const view = await loadMeetingView(id, caller, new Date());
  return c.json(view, 200, scheduleEtag(view));
});

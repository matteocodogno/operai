/**
 * GET /meetings/{id}/schedule-state (T21; specs/20261126-meeting-scheduling plan § API contracts; AC-5.4, N14, R11): the database's
 * view of a scheduled meeting, for the meeting page that polls it every minute.
 *
 *   200 { status, scheduled: true, plannedStart, plannedEnd, title, scheduleVersion, lastSyncedAt, answers: [{ participantId, answer }] }
 *       + ETag: "s<scheduleVersion>.<lastSyncedAt epoch ms>"      (".0" when the event was never synced)
 *   304  when `If-None-Match` carries that tag: nothing changed, no body
 *
 * DB ONLY: this module never imports `access.ts`, so no request here can reach Google (the sync job and the webhook keep the row
 * current). Who may read it is `openMeeting`, the rule of `GET /meetings/{id}`: creator, Operai participant, or host reader (the host
 * is asked only for a caller that is none of the first two); everyone else, and a missing id, get the identical 404.
 *
 * The tag is built from the same two numbers the body carries, because the client builds its `If-None-Match` from the body (the UI
 * cannot read response headers, plan Amendment 1). An answer that arrives moves `lastSyncedAt` and not the version, so a version-only
 * tag would hide it; a change made through our own schedule route moves the version. The status is part of the body but not of the
 * tag: it only leaves `draft` when a recording starts, and the page stops polling then (T47: scheduled draft only).
 *
 * The body carries no name and no email: a participant is a `participantId` and an answer. A participant whose answer is not set
 * reads `noAnswer`.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { db } from "../../lib/db";
import { IdParams, commonErrors } from "../../lib/http";
import { conflict, validationHook } from "../../lib/problem";
import { callerOf } from "../../meetings/caller";
import { derivedStatus } from "../../meetings/derived";
import { meetingNotFound, openMeeting } from "../../meetings/visibility";
import { calendarMeetingRead } from "../featureSwitch";

const ANSWERS = ["accepted", "declined", "tentative", "noAnswer"] as const;
type Answer = (typeof ANSWERS)[number];

/** The entity tag of a schedule state: `"s<scheduleVersion>.<lastSyncedAt epoch ms>"`, `.0` when never synced. */
export const scheduleStateTag = (scheduleVersion: number, lastSyncedAt: Date | null): string => `"s${scheduleVersion}.${lastSyncedAt?.getTime() ?? 0}"`;

/** RFC 9110 `If-None-Match`: `*`, or a list of entity tags compared weakly (a `W/` prefix is ignored). */
export function matchesIfNoneMatch(header: string | undefined, tag: string): boolean {
  if (header === undefined) return false;
  return header.split(",").some((part) => {
    const candidate = part.trim();
    return candidate === "*" || (candidate.startsWith("W/") ? candidate.slice(2) : candidate) === tag;
  });
}

const ScheduleStateSchema = z
  .object({
    status: z.string().openapi({ description: "The meeting's status as `GET /meetings/{id}` shows it." }),
    scheduled: z.literal(true),
    plannedStart: z.string().openapi({ description: "ISO 8601 with offset." }),
    plannedEnd: z.string().openapi({ description: "ISO 8601 with offset." }),
    title: z.string(),
    scheduleVersion: z.number().int(),
    lastSyncedAt: z.string().nullable().openapi({ description: "The last time the event was read back from Google; null when it never was." }),
    answers: z.array(z.object({ participantId: z.string(), answer: z.enum(ANSWERS) })),
  })
  .openapi("ScheduleState");

const route = createRoute({
  method: "get",
  path: "/meetings/{id}/schedule-state",
  tags: ["Calendar"],
  summary: "The schedule state of a meeting the caller may open",
  middleware: calendarMeetingRead,
  request: { params: IdParams },
  responses: {
    200: { description: "The schedule state", content: { "application/json": { schema: ScheduleStateSchema } } },
    304: { description: "`If-None-Match` matches the current state" },
    401: commonErrors[401],
    404: { description: "Not found (identical for a meeting the caller may not open), or the calendar is switched off" },
    409: { description: "`not_scheduled`: the meeting has no calendar event" },
  },
});

export const scheduleStateRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

scheduleStateRouter.openapi(route, async (c) => {
  const { id } = c.req.valid("param");
  await openMeeting(id, callerOf(c));

  const row = await db.meeting.findUnique({
    where: { id },
    select: {
      status: true,
      title: true,
      startsAt: true,
      plannedEndsAt: true,
      scheduleVersion: true,
      calendarEvent: { select: { lastSyncedAt: true } },
      participants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, answer: true } },
    },
  });
  // Deleted between the visibility check and this read: as if it had never been there.
  if (row === null) throw meetingNotFound();
  if (row.calendarEvent === null) throw conflict("not_scheduled", "This meeting is not on the calendar");

  const now = new Date();
  const session =
    row.status === "recording"
      ? await db.recordingSession.findFirst({
          where: { meetingId: id },
          orderBy: [{ startedAt: "desc" }, { id: "desc" }],
          select: { startedAt: true, lastChunkAt: true, lastBeatAt: true, paused: true, endedAt: true },
        })
      : null;

  const { lastSyncedAt } = row.calendarEvent;
  const tag = scheduleStateTag(row.scheduleVersion, lastSyncedAt);
  const headers = { ETag: tag, "Cache-Control": "private, no-store" };
  if (matchesIfNoneMatch(c.req.header("If-None-Match"), tag)) return c.body(null, 304, headers) as never;

  const answer = (value: string | null): Answer => (value === null || value === "no_answer" ? "noAnswer" : (value as Answer));
  return c.json(
    {
      status: derivedStatus(row.status, session, now),
      scheduled: true as const,
      plannedStart: row.startsAt.toISOString(),
      // As the meeting view: always set on a scheduled meeting; the start is the safe reading of one that is not.
      plannedEnd: (row.plannedEndsAt ?? row.startsAt).toISOString(),
      title: row.title,
      scheduleVersion: row.scheduleVersion,
      lastSyncedAt: lastSyncedAt?.toISOString() ?? null,
      answers: row.participants.map((p) => ({ participantId: p.id, answer: answer(p.answer) })),
    },
    200,
    headers,
  );
});

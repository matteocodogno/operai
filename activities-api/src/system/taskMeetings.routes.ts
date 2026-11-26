/**
 * The lines a task shows for the meetings planned from it (specs/20261126-meeting-scheduling AC-6.6, AC-6.7, AC-6.8, AC-10.2;
 * plan § Tasks and § API contracts): meetings-api's own outbox tells activities-api, as itself, that a meeting planned from a task
 * exists, moved, was cancelled or was deleted. A scoped service JWT (scope `task-meetings.write`, `sub` `system:meetings-api`, `aud` =
 * SERVICE_AUDIENCE); no user JWT is a credential and every credential failure is the same 401 (systemAuth).
 *
 *   PUT    /system/v1/task-meetings/{meetingId}         { seq, taskId, plannedStart, cancelled } → { applied }
 *   DELETE /system/v1/task-meetings/{meetingId}?seq=n   → { applied }
 *
 * The line carries NO title: activities-api never stores one (A1). The title and the link come from meetings-api, to those who can
 * open the meeting. Nothing is written to projects-api whatever the task's host (AC-6.8): the line lives only here, on the task row.
 *
 * Everything runs in one transaction under `pg_advisory_xact_lock(hash(meetingId))`, ordered by `seq` through `task_meeting_state`
 * (as the meeting mirror is through `meeting_mirror_state`): the guard and the line commit together.
 *
 *   seq <= lastSeq     { applied: false }: a duplicate, a retry or a reordered notice is harmless
 *   tombstoned         { applied: false }: a deleted meeting is never brought back, by any later PUT
 *   task gone / not a task   { applied: false }, settled (200): there is nothing to retry; no row is written
 *   DELETE             removes the line and leaves a tombstone (`deleted`), even when no PUT was ever seen, so a PUT delivered
 *                      late cannot resurrect it
 *
 * `{ applied: false }` is always a 200: meetings-api settles its outbox row on any 2xx.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { createSystemAuthMiddleware, type SystemAuthVariables } from "../auth/systemAuth.middleware";
import { db } from "../lib/db";
import { idText } from "../lib/http";
import { validationHook } from "../lib/problem";

export const TASK_MEETINGS_SCOPE = "task-meetings.write";
export const TASK_MEETINGS_CALLERS = ["system:meetings-api"] as const;

/** Postgres INTEGER ceiling: `task_meeting_state.lastSeq` is an Int. */
const MAX_SEQ = 2_147_483_647;

const guard: MiddlewareHandler[] = [createSystemAuthMiddleware({ scope: TASK_MEETINGS_SCOPE, allowedSubs: TASK_MEETINGS_CALLERS })];

const unauthorized = { description: "Not a valid meetings-api service credential (always the same body)" };
const invalid = { description: "Validation failed" };

const Id = idText();
const Seq = z.number().int().min(0).max(MAX_SEQ);
// Digits only: `z.coerce.number()` would read an empty `?seq=` as 0 and apply it.
const QuerySeq = z
  .string()
  .regex(/^\d{1,10}$/, "seq must be a non-negative integer")
  .transform(Number)
  .refine((n) => n <= MAX_SEQ, "seq is too large");
const AppliedSchema = z.object({ applied: z.boolean() });
const applied = { description: "Whether the notice changed anything (false: older, repeated, tombstoned, or the task is gone)", content: { "application/json": { schema: AppliedSchema } } };

const PutBody = z
  .object({
    seq: Seq,
    taskId: Id,
    plannedStart: z.string().datetime({ offset: true }),
    cancelled: z.boolean(),
  })
  .strict();

const putRoute = createRoute({
  method: "put",
  path: "/system/v1/task-meetings/{meetingId}",
  tags: ["System"],
  summary: "A meeting planned from a task was linked, moved or cancelled: its line on the task, by seq (meetings-api only)",
  middleware: guard,
  request: { params: z.object({ meetingId: Id }), body: { content: { "application/json": { schema: PutBody } }, required: true } },
  responses: { 200: applied, 401: unauthorized, 422: invalid },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/system/v1/task-meetings/{meetingId}",
  tags: ["System"],
  summary: "A meeting planned from a task was deleted: remove its line and tombstone it, by seq (meetings-api only)",
  middleware: guard,
  request: { params: z.object({ meetingId: Id }), query: z.object({ seq: QuerySeq }) },
  responses: { 200: applied, 401: unauthorized, 422: invalid },
});

export const taskMeetingsRouter = new OpenAPIHono<{ Variables: SystemAuthVariables }>({ defaultHook: validationHook });

taskMeetingsRouter.openapi(putRoute, async (c) => {
  const { meetingId } = c.req.valid("param");
  const { seq, taskId, plannedStart, cancelled } = c.req.valid("json");

  const done = await db.$transaction(async (tx) => {
    // One delivery per meeting at a time; it also covers the very first notice, when there is no state row to lock yet.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"task-meeting:" + meetingId}, 0))`;

    const state = await tx.taskMeetingState.findUnique({ where: { meetingId } });
    if (state && (state.deleted || seq <= state.lastSeq)) return false;

    // The task must exist and be a task. The row is share-locked until commit, so a task deleted meanwhile waits for this
    // transaction (its cascade then takes the line) instead of failing the insert on the foreign key.
    const task = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM activity WHERE id = ${taskId} AND type = 'task' FOR KEY SHARE`;
    if (task.length === 0) return false;

    const planned = new Date(plannedStart);
    // The task a meeting was planned from never changes (meetings-api sets it at creation): an update keeps the original `taskId`.
    await tx.taskScheduledMeeting.upsert({
      where: { meetingId },
      create: { meetingId, taskId, plannedStart: planned, cancelled },
      update: { plannedStart: planned, cancelled },
    });
    await tx.taskMeetingState.upsert({ where: { meetingId }, create: { meetingId, lastSeq: seq }, update: { lastSeq: seq } });
    return true;
  });
  return c.json({ applied: done }, 200);
});

taskMeetingsRouter.openapi(deleteRoute, async (c) => {
  const { meetingId } = c.req.valid("param");
  const { seq } = c.req.valid("query");

  const done = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"task-meeting:" + meetingId}, 0))`;

    const state = await tx.taskMeetingState.findUnique({ where: { meetingId } });
    if (state && (state.deleted || seq <= state.lastSeq)) return false;

    await tx.taskScheduledMeeting.deleteMany({ where: { meetingId } });
    await tx.taskMeetingState.upsert({
      where: { meetingId },
      create: { meetingId, lastSeq: seq, deleted: true },
      update: { lastSeq: seq, deleted: true },
    });
    return true;
  });
  return c.json({ applied: done }, 200);
});

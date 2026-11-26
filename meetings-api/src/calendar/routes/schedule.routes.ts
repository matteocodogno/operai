/**
 * POST /meetings/schedule (T16) and POST /meetings/{id}/schedule (T18, add to calendar) (specs/20261126-meeting-scheduling
 * plan § API contracts, § Atomicity of create and change).
 *
 * `POST /meetings/schedule` (`meetings:access`, `Idempotency-Key` required) makes the Google event and the meeting together, Google first
 * (`calendar/scheduleService.ts`):
 *
 *   201 Meeting + ETag "s<scheduleVersion>"     200 with the same Meeting on an idempotent repeat
 *   422 validation { errors: [{ field, code }] } | host_not_registered | host_entity_not_found | origin_task_not_found
 *       | origin_task_host_mismatch | origin_task_without_parent | calendar_not_available | idempotency_key_reused
 *   403 meetings_access_required     409 schedule_in_progress + Retry-After     502 calendar_refused
 *   503 calendar_unavailable | host_unavailable | identity_unavailable | activities_unavailable
 *
 * The body is read as it comes and judged by the one schedule validator (T15): the route declares no field schema of its own, so a bad
 * field is always `errors: [{ field, code }]` and never a second error shape. The organiser is the verified JWT email
 * (`getCalendarAccess().forRequest(c)`); nothing in the body names whom to act as.
 *
 * `POST /meetings/{id}/schedule` stays a stub until T18 and keeps its guard stack.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { commonErrors } from "../../lib/http";
import { problem, validationHook } from "../../lib/problem";
import { callerOf } from "../../meetings/caller";
import { MeetingSchema } from "../../meetings/schemas";
import { loadMeetingView, scheduleEtag } from "../../meetings/view";
import { getCalendarAccess } from "../access";
import { calendarMeetingControl, calendarUser, notImplementedYet } from "../featureSwitch";
import { createScheduledMeeting } from "../scheduleService";
import { IN_PROGRESS_RETRY_AFTER_SECONDS } from "../scheduleRequests";

const ScheduleBody = z.unknown().openapi({
  description:
    "{ host: { app, entityType, entityId }, originTaskId?, title (1..200), format: in_person | online, language: en | it, " +
    "plannedStart, plannedEnd (ISO 8601 with an offset; start in the future, end after it, at most 3 h later), timeZone (IANA), " +
    "participants: ({ kind: 'user', userId } | { kind: 'external', name, organisation?, email })[] (at most 30, the creator not included) }",
});

const createResponses = {
  200: { description: "An idempotent repeat: the meeting the first request made", content: { "application/json": { schema: MeetingSchema } } },
  201: { description: "The meeting, scheduled", content: { "application/json": { schema: MeetingSchema } } },
  401: commonErrors[401],
  403: commonErrors[403],
  404: { description: "Calendar switched off" },
  409: { description: "schedule_in_progress (with Retry-After): another request holds the same Idempotency-Key" },
  422: {
    description:
      "validation { errors: [{ field, code }] }, host_not_registered, host_entity_not_found, origin_task_not_found, origin_task_host_mismatch, " +
      "origin_task_without_parent, calendar_not_available or idempotency_key_reused",
  },
  502: { description: "calendar_refused: Google rejected the event, nothing was created" },
  503: { description: "calendar_unavailable, host_unavailable, identity_unavailable or activities_unavailable: nothing was created" },
} as const;

const schedule = createRoute({
  method: "post",
  path: "/meetings/schedule",
  tags: ["Calendar"],
  summary: "Schedule a meeting: create the event and the meeting (meetings:access, Idempotency-Key)",
  middleware: calendarUser,
  request: { body: { content: { "application/json": { schema: ScheduleBody } } } },
  responses: createResponses,
});

const stubResponses = {
  401: commonErrors[401],
  403: commonErrors[403],
  404: { description: "Calendar switched off" },
  501: { description: "Not implemented yet" },
  503: commonErrors[503],
} as const;

const addToCalendar = createRoute({
  method: "post",
  path: "/meetings/{id}/schedule",
  tags: ["Calendar"],
  summary: "Add an existing draft to the calendar (creator control, Idempotency-Key)",
  middleware: calendarMeetingControl,
  responses: stubResponses,
});

export const scheduleRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

scheduleRouter.openapi(schedule, async (c) => {
  const caller = callerOf(c);
  const outcome = await createScheduledMeeting({
    body: c.req.valid("json"),
    idempotencyKey: c.req.header("Idempotency-Key"),
    caller,
    session: getCalendarAccess().forRequest(c),
  });

  if (outcome.kind === "in_progress") {
    const res = problem(
      { status: 409, code: "schedule_in_progress", detail: "This meeting is being scheduled; wait a moment and try again" },
      c.req.path,
    );
    res.headers.set("Retry-After", String(IN_PROGRESS_RETRY_AFTER_SECONDS));
    return res as never;
  }
  const view = await loadMeetingView(outcome.meetingId, caller, new Date());
  return c.json(view, outcome.kind === "created" ? 201 : 200, scheduleEtag(view)) as never;
});

scheduleRouter.openapi(addToCalendar, (c) => notImplementedYet(c) as never);

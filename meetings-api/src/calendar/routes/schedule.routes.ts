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
 * `POST /meetings/{id}/schedule` (T18, "Add to calendar", US-7; `calendarMeetingControl`, `Idempotency-Key` required) gives the draft the
 * creator already has its calendar event, by the same path (`addMeetingToCalendar`). The body is the form's current values (the same
 * members as above, without `host` and `originTaskId`: the host is the meeting's own, and nothing else of the meeting is taken from it):
 *
 *   201 Meeting + ETag "s<scheduleVersion>"     200 with the same Meeting on an idempotent repeat
 *   404 the meeting does not exist or is not the caller's to open (one and the same answer)
 *   403 creator_only | frozen | meetings_access_required (the plan's order, as every creator-control route)
 *   409 not_draft | already_scheduled | no_host | meeting_changed | schedule_in_progress (+ Retry-After)
 *   422 validation { errors: [{ field, code }] } (an external without an address: `participants[i].email` `required`, AC-7.3)
 *       | host_not_registered | host_entity_not_found | origin_task_* | calendar_not_available | idempotency_key_reused
 *   502 calendar_refused     503 calendar_unavailable | host_unavailable | identity_unavailable | activities_unavailable
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { IdParams, commonErrors } from "../../lib/http";
import { problem, validationHook } from "../../lib/problem";
import { callerOf } from "../../meetings/caller";
import { MeetingSchema } from "../../meetings/schemas";
import { loadMeetingView, scheduleEtag } from "../../meetings/view";
import { assertCreatorControl, openMeeting } from "../../meetings/visibility";
import { db } from "../../lib/db";
import { getCalendarAccess } from "../access";
import { calendarMeetingControl, calendarUser } from "../featureSwitch";
import { addMeetingToCalendar, createScheduledMeeting, parseIdempotencyKey, parseScheduleRequest, type ScheduleOutcome } from "../scheduleService";
import { validateSchedule } from "../validate";
import { enforceWriteBudget, externalEmailsOf } from "../writeBudget";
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

const addToCalendar = createRoute({
  method: "post",
  path: "/meetings/{id}/schedule",
  tags: ["Calendar"],
  summary: "Add an existing draft to the calendar (creator control, Idempotency-Key)",
  middleware: calendarMeetingControl,
  request: { params: IdParams, body: { content: { "application/json": { schema: ScheduleBody } } } },
  responses: {
    ...createResponses,
    404: { description: "The meeting does not exist or is not the caller's to open, or the calendar is switched off" },
    409: {
      description: "not_draft, already_scheduled, no_host, meeting_changed, or schedule_in_progress (with Retry-After)",
    },
  },
});

export const scheduleRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

/** 409 `schedule_in_progress`: another request holds the same Idempotency-Key. */
function inProgress(path: string): Response {
  const res = problem({ status: 409, code: "schedule_in_progress", detail: "This meeting is being scheduled; wait a moment and try again" }, path);
  res.headers.set("Retry-After", String(IN_PROGRESS_RETRY_AFTER_SECONDS));
  return res;
}

scheduleRouter.openapi(schedule, async (c) => {
  const caller = callerOf(c);
  // The write budget (F7): once the request is judged valid, before anything is written or Google is asked. An invalid request is the
  // service's 422 and costs nothing.
  const parsed = parseScheduleRequest(c.req.valid("json"), { now: () => new Date(), creatorUserId: caller.userId });
  if (parsed.ok && !("error" in parseIdempotencyKey(c.req.header("Idempotency-Key")))) {
    const refused = enforceWriteBudget(c.req.path, caller.userId, externalEmailsOf(parsed.value.schedule.participants));
    if (refused) return refused as never;
  }
  const outcome = await createScheduledMeeting({
    body: c.req.valid("json"),
    idempotencyKey: c.req.header("Idempotency-Key"),
    caller,
    session: getCalendarAccess().forRequest(c),
  });
  return answer(c, outcome, caller) as never;
});

scheduleRouter.openapi(addToCalendar, async (c) => {
  const { id } = c.req.valid("param");
  const caller = callerOf(c);
  // The plan's order, as every creator-control route: the identical 404, `creator_only`, `frozen`, `meetings_access_required`.
  const { meeting, role } = await openMeeting(id, caller);
  await assertCreatorControl(role, caller, meeting.creatorUserId);
  // The write budget (F7), as for a create; addresses already on the meeting are not new.
  const checked = validateSchedule(c.req.valid("json"), { now: () => new Date(), creatorUserId: caller.userId });
  if (checked.ok && !("error" in parseIdempotencyKey(c.req.header("Idempotency-Key")))) {
    const onMeeting = new Set(
      (await db.meetingParticipant.findMany({ where: { meetingId: id, userId: null }, select: { email: true } })).flatMap((r) =>
        r.email === null ? [] : [r.email.trim().toLowerCase()],
      ),
    );
    const fresh = externalEmailsOf(checked.value.participants).filter((e) => !onMeeting.has(e));
    const refused = enforceWriteBudget(c.req.path, caller.userId, fresh);
    if (refused) return refused as never;
  }
  const outcome = await addMeetingToCalendar({
    meetingId: id,
    body: c.req.valid("json"),
    idempotencyKey: c.req.header("Idempotency-Key"),
    caller,
    session: getCalendarAccess().forRequest(c),
  });
  return answer(c, outcome, caller) as never;
});

async function answer(c: Context, outcome: ScheduleOutcome, caller: ReturnType<typeof callerOf>): Promise<Response> {
  if (outcome.kind === "in_progress") return inProgress(c.req.path);
  const view = await loadMeetingView(outcome.meetingId, caller, new Date());
  return c.json(view, outcome.kind === "created" ? 201 : 200, scheduleEtag(view));
}

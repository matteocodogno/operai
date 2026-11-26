/**
 * PATCH /meetings/{id}/schedule (T19; specs/20261126-meeting-scheduling plan § API contracts, § Atomicity of create and change → Change;
 * AC-4.1, AC-4.2, AC-4.5, AC-4.6). `calendarMeetingControl`, `If-Match: "s<schedule.version>"` required.
 *
 * The body is the form's changed members (`title`, `format`, `language`, `plannedStart`, `plannedEnd`, `timeZone`, `participants`, each
 * optional; a member left out keeps the meeting's own; `participants` replaces the whole list). It is read as it comes and judged by the
 * one schedule validator (T15) over the stored meeting merged with it, so a bad field is `errors: [{ field, code }]` and never a second
 * error shape. The host and the origin task are not members: a scheduled meeting keeps them (AC-4.8).
 *
 *   200 Meeting + ETag "s<scheduleVersion>"      (also when the body changes nothing: no Google call, no version)
 *   404 the meeting does not exist or is not the caller's to open (one and the same answer), or the calendar is switched off
 *   403 creator_only | frozen | meetings_access_required (the plan's order, as every creator-control route)
 *   409 not_draft (AC-4.6) | not_scheduled | calendar_changed (Google's etag moved: the sync catches the meeting up)
 *   412 stale     428 precondition_required (If-Match absent or not `"s<n>"`)
 *   422 validation { errors: [{ field, code }] } | calendar_not_available | host/directory refusals as for a create
 *   502 calendar_refused     503 calendar_unavailable | identity_unavailable
 *   In every failure case nothing changed (AC-4.2).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { IdParams, commonErrors } from "../../lib/http";
import { validationHook } from "../../lib/problem";
import { callerOf } from "../../meetings/caller";
import { MeetingSchema } from "../../meetings/schemas";
import { loadMeetingView, scheduleEtag } from "../../meetings/view";
import { assertCreatorControl, openMeeting } from "../../meetings/visibility";
import { getCalendarAccess } from "../access";
import { calendarMeetingControl } from "../featureSwitch";
import { changeSchedule } from "../scheduleChange";

const ChangeBody = z.unknown().openapi({
  description:
    "{ title?, format?: in_person | online, language?: en | it, plannedStart?, plannedEnd? (ISO 8601 with an offset; a time that is not " +
    "changed is not judged again), timeZone? (IANA), participants?: ({ kind: 'user', userId } | { kind: 'external', name, organisation?, email })[] " +
    "(replaces the list; at most 30, the creator not included) }",
});

const route = createRoute({
  method: "patch",
  path: "/meetings/{id}/schedule",
  tags: ["Calendar"],
  summary: "Change a scheduled meeting and its calendar event (creator control, If-Match)",
  middleware: calendarMeetingControl,
  request: { params: IdParams, body: { content: { "application/json": { schema: ChangeBody } } } },
  responses: {
    200: { description: "The meeting after the change (or as it was, when nothing differed)", content: { "application/json": { schema: MeetingSchema } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "The meeting does not exist or is not the caller's to open, or the calendar is switched off" },
    409: { description: "not_draft, not_scheduled or calendar_changed" },
    412: { description: "stale: the meeting is not at the version the If-Match names" },
    422: { description: "validation { errors: [{ field, code }] }, calendar_not_available or a participant that is not an active colleague" },
    428: { description: "precondition_required: If-Match is absent or not \"s<version>\"" },
    502: { description: "calendar_refused: Google rejected the change, nothing changed" },
    503: { description: "calendar_unavailable or identity_unavailable: nothing changed" },
  },
});

export const scheduleChangeRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

scheduleChangeRouter.openapi(route, async (c) => {
  const { id } = c.req.valid("param");
  const caller = callerOf(c);
  // The plan's order, as every creator-control route: the identical 404, `creator_only`, `frozen`, `meetings_access_required`.
  const { meeting, role } = await openMeeting(id, caller);
  await assertCreatorControl(role, caller, meeting.creatorUserId);
  await changeSchedule({
    meetingId: id,
    body: c.req.valid("json"),
    ifMatch: c.req.header("If-Match"),
    caller,
    session: getCalendarAccess().forRequest(c),
  });
  const view = await loadMeetingView(id, caller, new Date());
  return c.json(view, 200, scheduleEtag(view)) as never;
});

/**
 * POST /meetings/{id}/cancel (T20; specs/20261126-meeting-scheduling plan § API contracts, § Atomicity of create and change → Cancel;
 * AC-4.3, AC-4.7, AC-6.5, AC-6.6, AC-9.3, A3, D14). `calendarMeetingControl`, no body.
 *
 * The creator's event is cancelled in Google first (`sendUpdates=all`: Google mails the invitees), then the meeting becomes `cancelled`
 * (`cancelledVia: creator`) with the `cancelled` host and task notices. Reminders find a cancelled meeting and do nothing.
 *
 *   200 Meeting (status "cancelled") + ETag "s<scheduleVersion>"
 *   404 the meeting does not exist or is not the caller's to open (one and the same answer), or the calendar is switched off
 *   403 creator_only | frozen | meetings_access_required (the plan's order, as every creator-control route)
 *   409 already_cancelled | not_draft | not_scheduled
 *   502 calendar_refused     503 calendar_unavailable | identity_unavailable
 *   In every failure case nothing changed (A3): the creator is told to try again.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { IdParams, commonErrors } from "../../lib/http";
import { validationHook } from "../../lib/problem";
import { callerOf } from "../../meetings/caller";
import { MeetingSchema } from "../../meetings/schemas";
import { loadMeetingView, scheduleEtag } from "../../meetings/view";
import { assertCreatorControl, openMeeting } from "../../meetings/visibility";
import { getCalendarAccess } from "../access";
import { cancelMeeting } from "../cancel";
import { calendarMeetingControl } from "../featureSwitch";
import { enforceWriteBudget } from "../writeBudget";

const route = createRoute({
  method: "post",
  path: "/meetings/{id}/cancel",
  tags: ["Calendar"],
  summary: "Cancel a scheduled meeting and its calendar event (creator control)",
  middleware: calendarMeetingControl,
  request: { params: IdParams },
  responses: {
    200: { description: "The meeting, now cancelled", content: { "application/json": { schema: MeetingSchema } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "The meeting does not exist or is not the caller's to open, or the calendar is switched off" },
    409: { description: "already_cancelled, not_draft or not_scheduled" },
    502: { description: "calendar_refused: Google rejected the cancellation, nothing changed" },
    503: { description: "calendar_unavailable or identity_unavailable: nothing changed, try again" },
  },
});

export const cancelRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

cancelRouter.openapi(route, async (c) => {
  const { id } = c.req.valid("param");
  const caller = callerOf(c);
  // The plan's order, as every creator-control route: the identical 404, `creator_only`, `frozen`, `meetings_access_required`.
  const { meeting, role } = await openMeeting(id, caller);
  await assertCreatorControl(role, caller, meeting.creatorUserId);
  // The write budget (F7), counted together with create, add and change; a cancel invites no one.
  const refused = enforceWriteBudget(c.req.path, caller.userId);
  if (refused) return refused as never;
  await cancelMeeting({ meetingId: id, session: getCalendarAccess().forRequest(c) });
  const view = await loadMeetingView(id, caller, new Date());
  return c.json(view, 200, scheduleEtag(view)) as never;
});

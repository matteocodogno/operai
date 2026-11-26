/**
 * POST /meetings/schedule (T16) and POST /meetings/{id}/schedule (T18, add to calendar) (specs/20261126-meeting-scheduling
 * plan § API contracts). STUBS until those tasks: each keeps its guard stack (switch, then authentication;
 * src/calendar/featureSwitch.ts) and answers 501. The fillers replace the handlers and the response schemas, and keep `middleware`.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { commonErrors } from "../../lib/http";
import { validationHook } from "../../lib/problem";
import { calendarMeetingControl, calendarUser, notImplementedYet } from "../featureSwitch";

const responses = {
  401: commonErrors[401],
  403: commonErrors[403],
  404: { description: "Calendar switched off" },
  501: { description: "Not implemented yet" },
  503: commonErrors[503],
} as const;

const schedule = createRoute({
  method: "post",
  path: "/meetings/schedule",
  tags: ["Calendar"],
  summary: "Schedule a meeting: create the event and the meeting (meetings:access, Idempotency-Key)",
  middleware: calendarUser,
  responses,
});

const addToCalendar = createRoute({
  method: "post",
  path: "/meetings/{id}/schedule",
  tags: ["Calendar"],
  summary: "Add an existing draft to the calendar (creator control, Idempotency-Key)",
  middleware: calendarMeetingControl,
  responses,
});

export const scheduleRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

scheduleRouter.openapi(schedule, (c) => notImplementedYet(c) as never);
scheduleRouter.openapi(addToCalendar, (c) => notImplementedYet(c) as never);

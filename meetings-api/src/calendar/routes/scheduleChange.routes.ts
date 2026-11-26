/**
 * PATCH /meetings/{id}/schedule (specs/20261126-meeting-scheduling plan § API contracts). A STUB until T19: it keeps its guard stack
 * (switch, then authentication; src/calendar/featureSwitch.ts) and answers 501. The filler replaces the handler and
 * the response schemas, and keeps `middleware`.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { commonErrors } from "../../lib/http";
import { validationHook } from "../../lib/problem";
import { calendarMeetingControl, notImplementedYet } from "../featureSwitch";

const route = createRoute({
  method: "patch",
  path: "/meetings/{id}/schedule",
  tags: ["Calendar"],
  summary: "Change a scheduled meeting (creator control)",
  middleware: calendarMeetingControl,
  responses: {
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Calendar switched off" },
    501: { description: "Not implemented yet" },
    503: commonErrors[503],
  },
});

export const scheduleChangeRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

scheduleChangeRouter.openapi(route, (c) => notImplementedYet(c) as never);

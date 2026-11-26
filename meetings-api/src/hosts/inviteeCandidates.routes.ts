/**
 * GET /hosts/{app}/{type}/{id}/invitee-candidates (T11) (specs/20261126-meeting-scheduling plan § API contracts).
 * A STUB until that task: behind the calendar switch, `meetings:access`, 501. The filler replaces the handler and the
 * response schema, and keeps `middleware`.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { AuthzVariables } from "../auth/authz.middleware";
import { calendarUser, notImplementedYet } from "../calendar/featureSwitch";
import { commonErrors } from "../lib/http";
import { validationHook } from "../lib/problem";

const inviteeCandidates = createRoute({
  method: "get",
  path: "/hosts/{app}/{type}/{id}/invitee-candidates",
  tags: ["Hosts"],
  summary: "The people of the host entity's company that can be invited (meetings:access)",
  middleware: calendarUser,
  responses: {
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Calendar switched off" },
    501: { description: "Not implemented yet" },
    503: commonErrors[503],
  },
});

export const inviteeCandidatesRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

inviteeCandidatesRouter.openapi(inviteeCandidates, (c) => notImplementedYet(c) as never);

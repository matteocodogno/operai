/**
 * POST /meetings/lookup (T22) (specs/20261126-meeting-scheduling plan § API contracts): `{ id, title }` only for the
 * meetings the caller can open. A STUB until that task: behind the calendar switch, any signed-in user, 501.
 * The filler replaces the handler and the response schema, and keeps `middleware`.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { AuthzVariables } from "../auth/authz.middleware";
import { calendarSignedIn, notImplementedYet } from "../calendar/featureSwitch";
import { commonErrors } from "../lib/http";
import { validationHook } from "../lib/problem";

const lookup = createRoute({
  method: "post",
  path: "/meetings/lookup",
  tags: ["Meetings"],
  summary: "The titles of the meetings the caller can open (signed in)",
  middleware: calendarSignedIn,
  responses: {
    401: commonErrors[401],
    404: { description: "Calendar switched off" },
    501: { description: "Not implemented yet" },
  },
});

export const lookupRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

lookupRouter.openapi(lookup, (c) => notImplementedYet(c) as never);

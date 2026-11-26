/**
 * POST /google/calendar/v1/notifications (T23) (specs/20261126-meeting-scheduling plan § public webhook). A STUB until
 * that task: switch, then a 1 KiB body limit (413), and NO Operai authentication, deliberately: Google calls it and the
 * handler verifies the channel itself. The filler replaces the handler (204 always) and keeps `middleware`.
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { validationHook } from "../../lib/problem";
import { calendarWebhook, notImplementedYet } from "../featureSwitch";

const notifications = createRoute({
  method: "post",
  path: "/google/calendar/v1/notifications",
  tags: ["Calendar"],
  summary: "Google Calendar push notification (no Operai authentication; the channel token is verified)",
  middleware: calendarWebhook,
  responses: {
    404: { description: "Calendar switched off" },
    413: { description: "Body above 1 KiB" },
    501: { description: "Not implemented yet" },
  },
});

export const webhookRouter = new OpenAPIHono({ defaultHook: validationHook });

webhookRouter.openapi(notifications, (c) => notImplementedYet(c) as never);

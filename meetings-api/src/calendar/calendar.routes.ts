/**
 * Every calendar route group, assembled and mounted at "/" by src/index.ts (specs/20261126-meeting-scheduling T8).
 * Each group lives in its own file; each route carries its own guard stack from `featureSwitch.ts`, whose first
 * element is the switch: with `MEETINGS_CALENDAR=off` every route here answers 404 and nothing else runs.
 *
 * A filler task edits only its own route file. Adding a route group is the one reason to edit this file.
 * (`POST /meetings/lookup` is mounted by meetings/meetings.routes.ts, with the other `/meetings` groups.)
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { inviteeCandidatesRouter } from "../hosts/inviteeCandidates.routes";
import { availabilityRouter } from "./routes/availability.routes";
import { cancelRouter } from "./routes/cancel.routes";
import { eventsRouter } from "./routes/events.routes";
import { preflightRouter } from "./routes/preflight.routes";
import { scheduleRouter } from "./routes/schedule.routes";
import { scheduleChangeRouter } from "./routes/scheduleChange.routes";
import { scheduleStateRouter } from "./routes/scheduleState.routes";
import { webhookRouter } from "./routes/webhook.routes";

export const calendarRouter = new OpenAPIHono();

calendarRouter.route("/", preflightRouter);
calendarRouter.route("/", scheduleRouter);
calendarRouter.route("/", scheduleChangeRouter);
calendarRouter.route("/", cancelRouter);
calendarRouter.route("/", scheduleStateRouter);
calendarRouter.route("/", eventsRouter);
calendarRouter.route("/", availabilityRouter);
calendarRouter.route("/", inviteeCandidatesRouter);
calendarRouter.route("/", webhookRouter);

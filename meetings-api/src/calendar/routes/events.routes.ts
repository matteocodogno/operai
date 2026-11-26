/**
 * GET /calendar/v1/events?from&to (specs/20261126-meeting-scheduling T29; plan § Calendar page and availability; AC-8.2, AC-8.3,
 * AC-8.4, AC-8.6, AC-8.7). The caller's own primary calendar for a period of at most 8 days, joined to the Operai meetings they
 * can open, plus their scheduled meetings of the period from the database. The work is in `../events.ts`.
 *
 * It keeps the guard stack T8 gave it (`calendarUser`: switch, then authentication, live resolve, `meetings:access`).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { commonErrors } from "../../lib/http";
import { validationHook } from "../../lib/problem";
import { callerOf } from "../../meetings/caller";
import { MeetingRowSchema } from "../../meetings/schemas";
import { CalendarRateLimitedError, getCalendarAccess } from "../access";
import { isRfc3339Instant } from "../calendarClient";
import { MAX_WINDOW_MS, loadEvents } from "../events";
import { calendarUser } from "../featureSwitch";

const Instant = z.string().refine(isRfc3339Instant, "must be an RFC 3339 date-time with an offset");

const EventsQuery = z
  .object({
    from: Instant.openapi({ description: "Start of the period, an RFC 3339 instant with an offset.", example: "2026-12-07T00:00:00+01:00" }),
    to: Instant.openapi({ description: "End of the period (exclusive), after `from` and at most 8 days later.", example: "2026-12-14T00:00:00+01:00" }),
  })
  .superRefine((q, ctx) => {
    const span = Date.parse(q.to) - Date.parse(q.from);
    if (Number.isNaN(span)) return; // a field already failed its own check
    if (span <= 0) ctx.addIssue({ code: "custom", path: ["to"], message: "must be after from" });
    else if (span > MAX_WINDOW_MS) ctx.addIssue({ code: "custom", path: ["to"], message: "must be at most 8 days after from" });
  });

const HostSchema = z
  .object({
    app: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    state: z.enum(["open", "closed", "missing", "unavailable"]),
    title: z.string().nullable(),
    href: z.string().nullable(),
  })
  .openapi("CalendarEventHost");

const EventSchema = z
  .object({
    id: z.string(),
    title: z.string().openapi({ description: "Empty when the Google event has no title." }),
    start: z.string().openapi({ description: "An RFC 3339 instant as Google gives it; the first day (`YYYY-MM-DD`) of an all-day event." }),
    end: z.string().openapi({ description: "An RFC 3339 instant as Google gives it; for an all-day event the day after its last one (`YYYY-MM-DD`)." }),
    allDay: z.boolean(),
    declined: z.boolean().openapi({ description: "The caller declined the event (A5)." }),
    operai: z
      .object({ meetingId: z.string(), host: HostSchema.nullable() })
      .nullable()
      .openapi({ description: "The Operai meeting this event belongs to, when the caller can open it; otherwise null, as an ordinary event (AC-8.3)." }),
  })
  .openapi("CalendarEvent");

const EventsAnswer = z.object({
  google: z.enum(["ok", "unavailable", "not_available"]),
  events: z.array(EventSchema).openapi({ description: "Empty unless `google` is `ok`. Working-location entries are never in it (A10)." }),
  operaiMeetings: z.array(MeetingRowSchema).openapi({ description: "The caller's own scheduled meetings of the period, from the database whatever Google says (AC-8.6)." }),
});

const route = createRoute({
  method: "get",
  path: "/calendar/v1/events",
  tags: ["Calendar"],
  summary: "The caller's calendar events for a period (meetings:access)",
  middleware: calendarUser,
  request: { query: EventsQuery },
  responses: {
    200: { description: "The period's events and the caller's scheduled meetings", content: { "application/json": { schema: EventsAnswer } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Calendar switched off" },
    422: commonErrors[422],
    429: { description: "Too many calendar reads; see `Retry-After` (seconds)" },
    503: commonErrors[503],
  },
});

export const eventsRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

eventsRouter.openapi(route, async (c) => {
  const { from, to } = c.req.valid("query");
  try {
    const answer = await loadEvents(getCalendarAccess().forRequest(c), callerOf(c), from, to);
    return c.json(answer, 200);
  } catch (error) {
    if (error instanceof CalendarRateLimitedError) {
      const response = error.toResponse(c.req.path);
      response.headers.set("Retry-After", String(error.retryAfter));
      return response as never;
    }
    throw error;
  }
});

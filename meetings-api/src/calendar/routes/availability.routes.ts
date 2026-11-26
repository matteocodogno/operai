/**
 * POST /calendar/v1/availability (specs/20261126-meeting-scheduling plan § API contracts; T30; AC-8.4, AC-8.5, A5, D3).
 *
 *   body  { from, to, userIds }   whole days in the caller's zone, at most 50 h, from >= now-24h, to <= now+366d; 1..31 Operai user ids
 *   200   { items: [{ userId, state: "known", busy: [{ start, end }] } | { userId, state: "unknown" }] }
 *   422   validation (window or ids), an id that is not an active user (`userIds[i]`)
 *   429   Retry-After   the caller's 20 calls a minute are used (counted by CalendarAccess, before any Google call), or `availability_daily_limit`
 *                      when 1 000 person-lookups (ids) are spent in the UTC day (`retryAfterSeconds` to UTC midnight; F6)
 *   503   identity_unavailable   the directory cannot answer: fail closed
 *
 * Any holder of `meetings:access` may ask for any active colleague (the directory is open to them already); of a colleague only
 * busy intervals ever leave (D3). The ids become addresses through the directory with the caller's own Bearer, and ONE
 * `freebusy.query` is made AS THE CALLER (`getCalendarAccess().forRequest(c)`): no colleague is ever impersonated. The guard stack
 * `calendarUser` (switch, JWT, live resolve, `meetings:access`) is kept.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { commonErrors } from "../../lib/http";
import { ProblemError, problem, unprocessable, validationHook } from "../../lib/problem";
import { CalendarRateLimitedError, getCalendarAccess } from "../access";
import { AVAILABILITY_DAILY_LOOKUPS, MAX_AVAILABILITY_USERS, buildAvailability, parseAvailabilityWindow } from "../availability";
import { type DailyCap, createDailyCap } from "../dailyCap";
import { resolveParticipantEmails } from "../directory";
import { calendarUser } from "../featureSwitch";

let dailyLookups: DailyCap = createDailyCap({ limit: AVAILABILITY_DAILY_LOOKUPS });
/** Tests: a cap on a fake clock (null: a fresh real-clock one). */
export function setAvailabilityCapForTests(cap: DailyCap | null): void {
  dailyLookups = cap ?? createDailyCap({ limit: AVAILABILITY_DAILY_LOOKUPS });
}

const Body = z.object({
  from: z.string().min(1).max(40),
  to: z.string().min(1).max(40),
  userIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_AVAILABILITY_USERS),
});

const Item = z.union([
  z.object({ userId: z.string(), state: z.literal("known"), busy: z.array(z.object({ start: z.string(), end: z.string() })) }),
  z.object({ userId: z.string(), state: z.literal("unknown") }),
]);

const route = createRoute({
  method: "post",
  path: "/calendar/v1/availability",
  tags: ["Calendar"],
  summary: "Free/busy of colleagues (meetings:access)",
  middleware: calendarUser,
  request: { body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: {
    200: { description: "One row per user: busy intervals, or unknown", content: { "application/json": { schema: z.object({ items: z.array(Item) }) } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Calendar switched off" },
    422: commonErrors[422],
    429: { description: "Too many availability requests (rate_limited), or the day's 1 000 person-lookups are used (availability_daily_limit); Retry-After says when to retry" },
    503: { description: "identity_unavailable, or auth is unavailable" },
  },
});

export const availabilityRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

availabilityRouter.openapi(route, async (c) => {
  const body = c.req.valid("json");

  const window = parseAvailabilityWindow(body.from, body.to, dailyLookups.now());
  if (!window.ok) {
    const field = window.field === "window" ? "to" : window.field;
    throw unprocessable(`${field}: ${window.code}`, { field, errors: [{ field, message: window.code }] }, "validation");
  }

  // The caller's daily budget (F6): each call costs its number of ids; checked before the directory and Google are asked.
  const caller = c.get("userId") as unknown;
  const callerKey = typeof caller === "string" && caller !== "" ? caller : "";
  const spent = dailyLookups.consume(callerKey, body.userIds.length);
  if (!spent.allowed) {
    if (spent.first) console.warn(`[calendar] availability daily cap reached user=${callerKey} count=${spent.used}`);
    const res = new ProblemError({
      status: 429,
      code: "availability_daily_limit",
      detail: "Too many availability lookups today; try again tomorrow",
      extras: { retryAfterSeconds: spent.retryAfterSeconds },
    }).toResponse(c.req.path);
    res.headers.set("Retry-After", String(spent.retryAfterSeconds));
    return res as never;
  }

  // One entry per distinct id, in the order asked.
  const ids = [...new Set(body.userIds)];
  const directory = await resolveParticipantEmails(c.req.header("Authorization") ?? "", ids);
  if (directory.status === "identity_unavailable") {
    return problem({ status: 503, detail: "The directory is unavailable", code: "identity_unavailable" }, c.req.path) as never;
  }
  if (directory.status === "inactive") {
    const first = directory.ids[0] as string;
    const field = `userIds.${body.userIds.indexOf(first)}`;
    throw unprocessable("userIds: not an active user", { field, errors: [{ field, message: "inactive" }] }, "validation");
  }

  const emails = new Map<string, string>();
  for (const id of ids) emails.set(id, directory.emails.get(id) as string);

  try {
    const items = await buildAvailability(getCalendarAccess().forRequest(c), emails, window);
    return c.json({ items }, 200) as never;
  } catch (error) {
    if (error instanceof CalendarRateLimitedError) {
      const res = error.toResponse(c.req.path);
      res.headers.set("Retry-After", String(error.retryAfter));
      return res as never;
    }
    throw error;
  }
});

/**
 * GET /calendar/v1/preflight (T21; specs/20261126-meeting-scheduling plan § API contracts; AC-1.9, AC-3.2, N2): whether the
 * caller's own Google calendar can be acted on, and the recording notice in both languages.
 *
 *   200 { calendar: "available" | "unavailable", recordingNotice: { en, it } }
 *   503 { code: "calendar_unavailable" }   the check itself failed (Google or its token endpoint is down): the UI's F state
 *
 * `unavailable` is the answer of an account that has no usable calendar: an address outside `MEETINGS_CALENDAR_DOMAINS` (no Google call
 * is made at all), or a delegation Google refuses (`not_available`: `unauthorized_client`, `invalid_grant`, a suspended or unknown
 * user). It is a normal 200: the form shows "Add to calendar" as unavailable, it is not an outage.
 *
 * The check is one `events.list` of the caller's own primary calendar, `maxResults=1` with no sync token: the adapter then asks
 * Google for the page tokens only (`TOKEN_ONLY_FIELDS`), so no event content is read, and it exercises exactly what scheduling needs,
 * the delegated token and the events scope. The subject is the verified JWT email (`getCalendarAccess().forRequest(c)`), the only way
 * to reach Google from a request.
 *
 * Cached 5 minutes PER CALLER, in process: a repeat inside the window makes no Google call. Only the two real answers are cached, never
 * a 503 (an outage must be re-checked, not remembered), and callers asking at the same moment share one check. The key is the user id
 * with the address that was checked, so a changed address is a new question. The cache holds a bounded number of callers.
 *
 * The notice text is `recordingNotice` of src/calendar/recordingNotice.ts, the constant the event description is built from.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../../auth/authz.middleware";
import { commonErrors } from "../../lib/http";
import { ProblemError, validationHook } from "../../lib/problem";
import { getCalendarAccess } from "../access";
import { CalendarError } from "../calendarClient";
import { calendarUser } from "../featureSwitch";
import { recordingNotice } from "../recordingNotice";

/** How long a real answer is remembered for a caller. */
export const PREFLIGHT_TTL_MS = 5 * 60_000;
/** Callers held at once; past it the expired are swept, then the oldest go. */
export const PREFLIGHT_MAX_ENTRIES = 5_000;

type Outcome = "available" | "unavailable";

const answers = new Map<string, { readonly outcome: Outcome; readonly until: number }>();
const inFlight = new Map<string, Promise<Outcome>>();
let clock: () => number = Date.now;

/** Tests only: a clock to cross the 5 minutes with, and an empty cache. `null` restores the real clock. */
export function resetPreflightForTests(now: (() => number) | null = null): void {
  answers.clear();
  inFlight.clear();
  clock = now ?? Date.now;
}

/** Tests only: callers currently remembered. */
export const preflightCacheSize = (): number => answers.size;

function remember(key: string, outcome: Outcome, at: number): void {
  if (answers.size >= PREFLIGHT_MAX_ENTRIES) {
    for (const [k, v] of answers) if (v.until <= at) answers.delete(k);
    // Still full of live answers: the oldest (insertion order) make room.
    for (const k of answers.keys()) {
      if (answers.size < PREFLIGHT_MAX_ENTRIES) break;
      answers.delete(k);
    }
  }
  answers.delete(key);
  answers.set(key, { outcome, until: at + PREFLIGHT_TTL_MS });
}

const calendarUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "calendar_unavailable", detail: "Your calendar cannot be checked right now" });

const PreflightAnswer = z
  .object({
    calendar: z.enum(["available", "unavailable"]).openapi({ description: "`unavailable`: no usable Google calendar for this account (AC-1.9)." }),
    recordingNotice: z
      .object({ en: z.string(), it: z.string() })
      .openapi({ description: "The owner's recording notice in each language, the constant the event description uses (AC-3.2)." }),
  })
  .openapi("CalendarPreflight");

const route = createRoute({
  method: "get",
  path: "/calendar/v1/preflight",
  tags: ["Calendar"],
  summary: "Whether the caller's calendar can be used (meetings:access)",
  middleware: calendarUser,
  responses: {
    200: { description: "The calendar's availability and the recording notice", content: { "application/json": { schema: PreflightAnswer } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Calendar switched off" },
    503: { description: "`calendar_unavailable` (the check itself failed), or the authorization service is unavailable" },
  },
});

export const preflightRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

preflightRouter.openapi(route, async (c) => {
  const session = getCalendarAccess().forRequest(c);
  const key = session.callerId === undefined ? null : `${session.callerId}\n${session.email}`;

  const check = async (): Promise<Outcome> => {
    // Outside the domains nobody is asked: the answer is known without Google (the access layer would refuse the call too).
    if (!session.inDomain) return "unavailable";
    try {
      await session.listEvents({ maxResults: 1 });
      return "available";
    } catch (error) {
      if (error instanceof CalendarError && error.code === "not_available") return "unavailable";
      // `unavailable`, or anything else Google or the token endpoint did: the check failed, which is not an answer.
      if (error instanceof ProblemError) throw error;
      throw calendarUnavailable();
    }
  };

  let outcome: Outcome;
  if (key === null) {
    outcome = await check();
  } else {
    const at = clock();
    const known = answers.get(key);
    if (known !== undefined && known.until > at) {
      outcome = known.outcome;
    } else {
      let pending = inFlight.get(key);
      if (pending === undefined) {
        pending = check().then(
          (result) => {
            remember(key, result, clock());
            return result;
          },
        );
        inFlight.set(key, pending);
        // Settled either way, the slot is freed (a failure is never kept).
        const free = (): void => void (inFlight.get(key) === pending && inFlight.delete(key));
        pending.then(free, free);
      }
      outcome = await pending;
    }
  }

  return c.json({ calendar: outcome, recordingNotice: { en: recordingNotice.en, it: recordingNotice.it } }, 200, { "Cache-Control": "private, no-store" });
});

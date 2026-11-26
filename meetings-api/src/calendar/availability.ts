/**
 * Availability of colleagues for `POST /calendar/v1/availability` (specs/20261126-meeting-scheduling plan § Calendar page and
 * availability; AC-8.4, AC-8.5, A5, D3).
 *
 * Two pure pieces, so the route stays thin and the rules are testable without HTTP:
 *
 *   `parseAvailabilityWindow`  the window must cover whole days (A5: the UI sends every day the planned time touches) and be at
 *                              most 50 hours. The request carries no time zone, so a "day boundary" is local midnight in the
 *                              offset each bound itself carries (`2026-12-01T00:00:00+01:00`; `Z` is midnight UTC). Both bounds
 *                              need an explicit offset, so an ambiguous local time is refused rather than guessed.
 *   `buildAvailability`        one `freeBusy` call AS THE CALLER (`CalendarSession`, never a colleague), then per user either
 *                              `known` with `{ start, end }` intervals and nothing else, or `unknown`.
 *
 * What leaves the server (D3): only `userId`, `state` and `busy[].start|end`. The rows are BUILT field by field from the answer
 * (never spread from it), so whatever a client returns beyond start and end (an id, a title, a place, an attendee) cannot reach a
 * response. A user is `unknown` when Google reported `errors[]` for that calendar, when the address is outside the allowed
 * domains, when the interval list is not what the contract says, and, for everyone, when the whole call failed (AC-8.5). An
 * unknown is never shown as free: the strip says "unknown".
 *
 * A request over the rate limit is the one failure that is NOT an unknown: `CalendarRateLimitedError` propagates to the route.
 */

import { CalendarError } from "./calendarClient";
import type { CalendarSession } from "./access";
import { normaliseEmail } from "./access";

export const MAX_AVAILABILITY_USERS = 31;
export const MAX_AVAILABILITY_WINDOW_MS = 50 * 3_600_000;
/** `from` may be at most this far in the past, `to` this far ahead (plan amendment 6, F6). */
export const MAX_AVAILABILITY_PAST_MS = 24 * 3_600_000;
export const MAX_AVAILABILITY_AHEAD_MS = 366 * 86_400_000;
/** Person-lookups a caller may spend per UTC day (each call costs its number of `userIds`). */
export const AVAILABILITY_DAILY_LOOKUPS = 1000;

// Local midnight only: seconds and any fraction are zero. The offset is mandatory.
const MIDNIGHT = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export type WindowResult =
  | { readonly ok: true; readonly timeMin: string; readonly timeMax: string }
  | { readonly ok: false; readonly field: "from" | "to" | "window"; readonly code: "invalid" | "not_whole_days" | "too_early" | "too_late" | "not_after_from" | "too_long" };

type Bound = { readonly at: number } | { readonly code: "invalid" | "not_whole_days" };

/** The instant of a local midnight with its offset; `invalid` when it is not a real date or offset, `not_whole_days` for any other time. */
function parseBound(raw: unknown): Bound {
  if (typeof raw !== "string") return { code: "invalid" };
  const value = raw.trim();
  const midnight = MIDNIGHT.exec(value);
  if (!midnight) {
    // A well-formed date-time with an offset that is not midnight is a window off the day boundaries; anything else is malformed.
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value))
      ? { code: "not_whole_days" }
      : { code: "invalid" };
  }
  const [, y, mo, d, offset = "Z"] = midnight;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const local = Date.UTC(year, month - 1, day);
  const real = new Date(local);
  if (real.getUTCFullYear() !== year || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) return { code: "invalid" };
  let offsetMs = 0;
  if (offset !== "Z") {
    const hours = Number(offset.slice(1, 3));
    const minutes = Number(offset.slice(4, 6));
    if (hours > 14 || minutes > 59) return { code: "invalid" };
    offsetMs = (hours * 60 + minutes) * 60_000 * (offset.startsWith("-") ? -1 : 1);
  }
  return { at: local - offsetMs };
}

export function parseAvailabilityWindow(from: unknown, to: unknown, now: number = Date.now()): WindowResult {
  const start = parseBound(from);
  const end = parseBound(to);
  if ("code" in start) return { ok: false, field: "from", code: start.code };
  if ("code" in end) return { ok: false, field: "to", code: end.code };
  if (start.at < now - MAX_AVAILABILITY_PAST_MS) return { ok: false, field: "from", code: "too_early" };
  if (end.at > now + MAX_AVAILABILITY_AHEAD_MS) return { ok: false, field: "to", code: "too_late" };
  if (end.at <= start.at) return { ok: false, field: "window", code: "not_after_from" };
  if (end.at - start.at > MAX_AVAILABILITY_WINDOW_MS) return { ok: false, field: "window", code: "too_long" };
  return { ok: true, timeMin: new Date(start.at).toISOString(), timeMax: new Date(end.at).toISOString() };
}

export type AvailabilityItem =
  | { readonly userId: string; readonly state: "known"; readonly busy: readonly { readonly start: string; readonly end: string }[] }
  | { readonly userId: string; readonly state: "unknown" };

/** An RFC 3339 instant as a string (what Google answers); anything else makes the whole row unknown. */
const isInstant = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/**
 * `emails`: Operai user id to address, in the order the ids were asked (one entry per distinct id).
 * Resolves to one item per id, in that order.
 */
export async function buildAvailability(
  session: CalendarSession,
  emails: ReadonlyMap<string, string>,
  window: { readonly timeMin: string; readonly timeMax: string },
): Promise<AvailabilityItem[]> {
  const ids = [...emails.keys()];
  const unknown = (): AvailabilityItem[] => ids.map((userId) => ({ userId, state: "unknown" }));

  let calendars: Awaited<ReturnType<CalendarSession["freeBusy"]>>["calendars"];
  try {
    ({ calendars } = await session.freeBusy({ ...window, calendars: [...new Set([...emails.values()].map(normaliseEmail))] }));
  } catch (error) {
    // The closed failures (not available, unavailable, refused) are "we could not read it": every row unknown, the call still 200.
    // The rate limit and anything unexpected are not.
    if (error instanceof CalendarError) return unknown();
    throw error;
  }

  return ids.map((userId): AvailabilityItem => {
    const row = Object.hasOwn(calendars, normaliseEmail(emails.get(userId) ?? ""))
      ? calendars[normaliseEmail(emails.get(userId) ?? "")]
      : undefined;
    if (!row || (row.errors?.length ?? 0) > 0 || !Array.isArray(row.busy)) return { userId, state: "unknown" };
    const busy: { start: string; end: string }[] = [];
    for (const interval of row.busy as readonly { start?: unknown; end?: unknown }[]) {
      if (!isInstant(interval?.start) || !isInstant(interval?.end)) return { userId, state: "unknown" };
      busy.push({ start: interval.start, end: interval.end });
    }
    return { userId, state: "known", busy };
  });
}

/**
 * In-process sliding-window rate limits for the calendar's two caller-facing reads (specs/20261126-meeting-scheduling plan.md
 * § Quotas and rate limits): availability 20 calls per minute per caller, the Calendar page 30 per minute per caller.
 *
 * Nothing is persisted: a restart forgets the windows, which only ever loosens a limit for a minute. `CalendarAccess` (T7)
 * consumes them on the request path, so a route cannot forget one; a job's organiser session has none.
 *
 * A window keeps the timestamps of the calls it allowed (a refused call does not extend the wait). The key is the caller's
 * Operai user id, never an email.
 */

export interface RateWindowOptions {
  /** Calls allowed inside any `windowMs`. */
  readonly limit: number;
  readonly windowMs: number;
  /** Epoch milliseconds. Default: `Date.now`. */
  readonly now?: () => number;
  /** Keys held before expired ones are swept. Default 5000. */
  readonly sweepAt?: number;
}

export type RateDecision =
  | { readonly allowed: true }
  /** `retryAfter`: whole seconds (at least 1) until the oldest counted call leaves the window. */
  | { readonly allowed: false; readonly retryAfter: number };

export interface RateWindow {
  /** Counts one call for `key` when it fits; otherwise answers when to retry and counts nothing. */
  consume(key: string): RateDecision;
  /** Keys currently holding at least one timestamp (for tests and the sweep). */
  size(): number;
}

export function createRateWindow(options: RateWindowOptions): RateWindow {
  if (!Number.isInteger(options.limit) || options.limit < 1) throw new Error("rate window limit must be a positive integer");
  if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) throw new Error("rate window must be positive");
  const now = options.now ?? Date.now;
  const sweepAt = options.sweepAt ?? 5_000;
  const hits = new Map<string, number[]>();

  const sweep = (at: number): void => {
    for (const [key, stamps] of hits) {
      const last = stamps[stamps.length - 1];
      if (last === undefined || last <= at - options.windowMs) hits.delete(key);
    }
  };

  return {
    consume(key) {
      const at = now();
      if (hits.size >= sweepAt) sweep(at);
      const live = (hits.get(key) ?? []).filter((stamp) => stamp > at - options.windowMs);
      if (live.length >= options.limit) {
        hits.set(key, live);
        // `live` is non-empty and ordered: its oldest entry is the one whose expiry frees a slot.
        const oldest = live[0] as number;
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((oldest + options.windowMs - at) / 1000)) };
      }
      live.push(at);
      hits.set(key, live);
      return { allowed: true };
    },
    size: () => hits.size,
  };
}

export const WINDOW_MS = 60_000;
export const AVAILABILITY_LIMIT_PER_MINUTE = 20;
export const EVENTS_LIMIT_PER_MINUTE = 30;

export type RateKind = "availability" | "events";

export interface CalendarRateLimits {
  consume(kind: RateKind, callerId: string): RateDecision;
}

/** The two windows of the plan, one set per `CalendarAccess`. */
export function createCalendarRateLimits(now?: () => number): CalendarRateLimits {
  const windows: Record<RateKind, RateWindow> = {
    availability: createRateWindow({ limit: AVAILABILITY_LIMIT_PER_MINUTE, windowMs: WINDOW_MS, ...(now ? { now } : {}) }),
    events: createRateWindow({ limit: EVENTS_LIMIT_PER_MINUTE, windowMs: WINDOW_MS, ...(now ? { now } : {}) }),
  };
  return { consume: (kind, callerId) => windows[kind].consume(callerId) };
}

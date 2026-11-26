/**
 * Per-key budgets that reset at UTC midnight (specs/20261126-meeting-scheduling plan § Amendments during implementation, 6:
 * F6 the availability person-lookups, F7 the distinct external addresses). In-process: a restart forgets the day, and with N
 * replicas the effective cap is N times larger (accepted by the plan).
 *
 *   `consume(key, cost)`            counts `cost` units; refused (and nothing counted) when the day's total would pass `limit`.
 *   `consumeDistinct(key, members)` counts only the members not yet seen today for that key (a repeated member is never counted
 *                                   twice); refused (and none remembered) when the new total would pass `limit`.
 *
 * A key is the caller's Operai user id (never an address). `refusal.first` is true on the first refusal of a key's UTC day, so a
 * caller can log once per day. Counters of past days are dropped on the next call.
 */

export interface DailyCapOptions {
  /** Units allowed per key per UTC day. */
  readonly limit: number;
  /** Epoch milliseconds. Default: `Date.now`. */
  readonly now?: () => number;
}

export type DailyCapDecision =
  | { readonly allowed: true; readonly used: number }
  | {
      readonly allowed: false;
      /** Units counted so far today (what a refused call did not add to). */
      readonly used: number;
      /** Whole seconds (at least 1) to the next UTC midnight. */
      readonly retryAfterSeconds: number;
      /** True for the first refusal of this key's UTC day. */
      readonly first: boolean;
    };

export interface DailyCap {
  consume(key: string, cost?: number): DailyCapDecision;
  consumeDistinct(key: string, members: Iterable<string>): DailyCapDecision;
  /** Units counted for `key` today. */
  used(key: string): number;
  readonly limit: number;
  readonly now: () => number;
}

const DAY_MS = 86_400_000;

/** Seconds from `at` to the next UTC midnight, at least 1. */
export function secondsToUtcMidnight(at: number): number {
  const next = (Math.floor(at / DAY_MS) + 1) * DAY_MS;
  return Math.max(1, Math.ceil((next - at) / 1000));
}

interface Entry {
  count: number;
  readonly seen: Set<string>;
  refused: boolean;
}

export function createDailyCap(options: DailyCapOptions): DailyCap {
  if (!Number.isInteger(options.limit) || options.limit < 1) throw new Error("daily cap limit must be a positive integer");
  const now = options.now ?? Date.now;
  let day = Math.floor(now() / DAY_MS);
  const entries = new Map<string, Entry>();

  /** The entry of `key` for today; the whole table is dropped when the UTC day has changed. */
  function entryOf(at: number, key: string): Entry {
    const today = Math.floor(at / DAY_MS);
    if (today !== day) {
      entries.clear();
      day = today;
    }
    let entry = entries.get(key);
    if (!entry) {
      entry = { count: 0, seen: new Set(), refused: false };
      entries.set(key, entry);
    }
    return entry;
  }

  function refuse(at: number, entry: Entry): DailyCapDecision {
    const first = !entry.refused;
    entry.refused = true;
    return { allowed: false, used: entry.count, retryAfterSeconds: secondsToUtcMidnight(at), first };
  }

  return {
    limit: options.limit,
    now,
    consume(key, cost = 1) {
      const at = now();
      const entry = entryOf(at, key);
      if (entry.count + cost > options.limit) return refuse(at, entry);
      entry.count += cost;
      return { allowed: true, used: entry.count };
    },
    consumeDistinct(key, members) {
      const at = now();
      const entry = entryOf(at, key);
      const fresh = [...new Set(members)].filter((m) => !entry.seen.has(m));
      if (entry.count + fresh.length > options.limit) return refuse(at, entry);
      for (const m of fresh) entry.seen.add(m);
      entry.count += fresh.length;
      return { allowed: true, used: entry.count };
    },
    used: (key) => (Math.floor(now() / DAY_MS) === day ? (entries.get(key)?.count ?? 0) : 0),
  };
}

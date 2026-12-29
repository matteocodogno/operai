/**
 * In-process sliding-window rate limiter and the team windows of projects-api (specs/20261126-teams T11, D13, D15).
 *
 * The limiter is copied from `auth/src/lib/rateLimiter.ts` (no shared package exists; the suite copies it, as
 * estimai-api does) with three additions:
 *   - `peek(key)`: what `consume` would answer, recording nothing. `admitTeamRead` needs it to look at two windows
 *     and spend neither unless both have room;
 *   - `reset()`: forgets every key (tests: `resetWorld()`);
 *   - `clock`: the time used when a call passes none, so a test can move every window at once.
 *
 * Semantics that D15 relies on, unchanged from auth: only an ADMITTED attempt is recorded, so a refused attempt never
 * delays the caller's recovery, and trying again never extends a wait. Counters are per process, like every limiter in
 * the suite: projects-api runs one replica (R12); `scripts/check-single-replica.ts` refuses another figure in
 * `.railway/railway.ts`.
 *
 * Three module-scope windows, 10 minutes each:
 *   - `attachableTeamsLimiter`: `GET /attachable-teams`, 120 per caller (D13). Its own budget, never the page reads'.
 *   - `teamReadPersonLimiter` + `teamReadServiceLimiter`: the project page's fresh team read, 120 per verified `sub`
 *     and 2 400 for the whole service (D15). `admitTeamRead(sub)` consults both. The activity-host and meeting-host
 *     resolves, and `GET /attached-teams`, use the cached read and never come here (AC-5.6).
 */

export interface RateLimitResult {
  /** Whether this attempt is admitted under the configured window. */
  allowed: boolean;
  /**
   * Milliseconds until the key's oldest counted attempt ages out of the window, i.e. the earliest time another
   * attempt could be admitted. Always 0 when `allowed` is true.
   */
  retryAfterMs: number;
}

export interface RateLimiter {
  /**
   * Records `cost` attempts (1 when absent) for `key` when the window has room for all of them (and says so), else records
   * nothing.
   */
  consume(key: string, now?: number, cost?: number): RateLimitResult;
  /** The answer `consume` would give for `key` right now, recording nothing. */
  peek(key: string, now?: number, cost?: number): RateLimitResult;
  /** Forgets every key. */
  reset(): void;
}

export interface RateLimiterOptions {
  /** Maximum admitted attempts per key within `windowMs`. */
  limit: number;
  /** Sliding window size, in milliseconds. */
  windowMs: number;
  /** How often to sweep the whole map for keys with nothing left inside the window. Defaults to `windowMs`. */
  pruneIntervalMs?: number;
  /**
   * Upper bound on distinct keys held (default: unbounded). At the cap a NEW key is counted under one shared overflow
   * key instead of getting its own entry; keys already present keep their own counts.
   */
  maxKeys?: number;
  /** The time used when `consume`/`peek` is called without one (default `Date.now`). */
  clock?: () => number;
}

/** Counted in place of any new key past `maxKeys`. Not a value a caller can choose (NUL-prefixed). */
const OVERFLOW_KEY = "\u0000overflow";

/** Creates an in-process sliding-window `RateLimiter`. Two calls make two INDEPENDENT limiters (own `Map`). */
export function createSlidingWindowRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { limit, windowMs, maxKeys } = options;
  const clock = options.clock ?? Date.now;
  const pruneIntervalMs = options.pruneIntervalMs ?? windowMs;
  // At the cap a prune is attempted per new key, so throttle it: a flood of distinct keys must not turn every request
  // into a full sweep.
  const capPruneMinMs = Math.min(1000, pruneIntervalMs);

  const hits = new Map<string, number[]>();
  // Set by the first consume, so an injected clock (tests) and the real one both measure from their own start.
  let lastPruneAt: number | undefined;

  const freshTimestamps = (timestamps: number[], now: number): number[] => timestamps.filter((t) => now - t < windowMs);

  function pruneAll(now: number): void {
    for (const [key, timestamps] of hits) {
      const fresh = freshTimestamps(timestamps, now);
      if (fresh.length === 0) hits.delete(key);
      else if (fresh.length !== timestamps.length) hits.set(key, fresh);
    }
    lastPruneAt = now;
  }

  // The wait is until enough of the oldest attempts have left to make room for all of `cost`.
  const answer = (existing: number[], now: number, cost: number): RateLimitResult => {
    const over = existing.length + cost - limit;
    if (over <= 0) return { allowed: true, retryAfterMs: 0 };
    const last = existing[Math.min(over, existing.length) - 1];
    return { allowed: false, retryAfterMs: last === undefined ? windowMs : Math.max(0, windowMs - (now - last)) };
  };

  return {
    consume(key, now = clock(), cost = 1) {
      lastPruneAt ??= now;
      if (now - lastPruneAt >= pruneIntervalMs) pruneAll(now);

      if (maxKeys !== undefined && !hits.has(key) && hits.size >= maxKeys) {
        if (now - lastPruneAt >= capPruneMinMs) pruneAll(now);
        if (!hits.has(key) && hits.size >= maxKeys) key = OVERFLOW_KEY;
      }

      const existing = freshTimestamps(hits.get(key) ?? [], now);
      const result = answer(existing, now, cost);
      // Reject without recording: a refused attempt must not further delay the caller's recovery.
      if (result.allowed) for (let i = 0; i < cost; i++) existing.push(now);
      hits.set(key, existing);
      return result;
    },

    peek(key, now = clock(), cost = 1) {
      // Mirrors `consume`'s key choice (a new key at the cap reads the overflow key) but changes nothing, not even a prune.
      if (maxKeys !== undefined && !hits.has(key) && hits.size >= maxKeys) key = OVERFLOW_KEY;
      return answer(freshTimestamps(hits.get(key) ?? [], now), now, cost);
    },

    reset() {
      hits.clear();
      lastPruneAt = undefined;
    },
  };
}

// ─── The team windows (D13, D15) ──────────────────────────────────────────────────────────────────────────────────

/** The one window length of the three limits below, 10 minutes, auth's. */
export const TEAM_READ_WINDOW_MS = 600_000;
/** `GET /attachable-teams`: requests per caller per window (D13). */
export const ATTACHABLE_TEAMS_CALLER_LIMIT = 120;
/** The project page's fresh team read: admitted reads per verified `sub` per window (D15). */
export const TEAM_READ_PERSON_LIMIT = 120;
/** The same read, all people together: leaves 600 of auth's 3 000 for the cached path (D15). */
export const TEAM_READ_SERVICE_LIMIT = 2400;

/** Added to the clock of every team window, by tests only (`advanceTeamLimitersForTests`). */
let testOffsetMs = 0;
const teamClock = (): number => Date.now() + testOffsetMs;

export const attachableTeamsLimiter: RateLimiter = createSlidingWindowRateLimiter({
  limit: ATTACHABLE_TEAMS_CALLER_LIMIT,
  windowMs: TEAM_READ_WINDOW_MS,
  clock: teamClock,
});
export const teamReadPersonLimiter: RateLimiter = createSlidingWindowRateLimiter({
  limit: TEAM_READ_PERSON_LIMIT,
  windowMs: TEAM_READ_WINDOW_MS,
  clock: teamClock,
});
export const teamReadServiceLimiter: RateLimiter = createSlidingWindowRateLimiter({
  limit: TEAM_READ_SERVICE_LIMIT,
  windowMs: TEAM_READ_WINDOW_MS,
  clock: teamClock,
});

/** The service window has one key. */
const SERVICE_KEY = "service";

export type TeamReadAdmission =
  | { readonly admitted: true }
  | {
      readonly admitted: false;
      /** Whose window refused: the person's own (`"person"`) or the service's (`"service"`). */
      readonly window: "person" | "service";
      /** Whole seconds until the person's oldest admitted read leaves the window, 1..600; `null` for the service's. */
      readonly retryAfterSeconds: number | null;
    };

/** Last time a refusal of `<window>:<sub>` was logged: one line per person and window per 10 minutes. */
const loggedAt = new Map<string, number>();

function logFirstRefusal(sub: string, window: "person" | "service", now: number): void {
  const key = `${window}:${sub}`;
  const last = loggedAt.get(key);
  if (last !== undefined && now - last < TEAM_READ_WINDOW_MS) return;
  for (const [k, at] of loggedAt) if (now - at >= TEAM_READ_WINDOW_MS) loggedAt.delete(k);
  loggedAt.set(key, now);
  // The actor id only: no project, team or name (D15).
  console.warn(`[teams] page-read limited actor=${sub} window=${window}`);
}

/**
 * Whether the project page may make a fresh team read for `sub` (D15). Both windows are looked at first and BOTH are
 * spent only when both have room, with no `await` in between, so the check is atomic in the one event loop. A refused
 * read records nothing, in either window. When both would refuse, the person's is the answer: it is the one they can
 * act on; a service refusal alone says nothing about a limit of theirs.
 */
export function admitTeamRead(sub: string, now: number = teamClock()): TeamReadAdmission {
  const person = teamReadPersonLimiter.peek(sub, now);
  if (!person.allowed) {
    logFirstRefusal(sub, "person", now);
    return {
      admitted: false,
      window: "person",
      retryAfterSeconds: Math.min(600, Math.max(1, Math.ceil(person.retryAfterMs / 1000))),
    };
  }
  if (!teamReadServiceLimiter.peek(SERVICE_KEY, now).allowed) {
    logFirstRefusal(sub, "service", now);
    return { admitted: false, window: "service", retryAfterSeconds: null };
  }
  teamReadPersonLimiter.consume(sub, now);
  teamReadServiceLimiter.consume(SERVICE_KEY, now);
  return { admitted: true };
}

/** Tests: forgets every team window (the attach search's and both page-read windows), the log memory and the clock offset. */
export function resetTeamLimiters(): void {
  attachableTeamsLimiter.reset();
  teamReadPersonLimiter.reset();
  teamReadServiceLimiter.reset();
  loggedAt.clear();
  testOffsetMs = 0;
}

/** Tests: moves the clock of every team window forward, as time passing would. */
export function advanceTeamLimitersForTests(ms: number): void {
  testOffsetMs += ms;
}

// ─── The guests' sign-in windows (specs/20261221-service-desk-portal T8; plan § Security, "portal enumeration") ──────
// Keys are a source address, a guest id or one constant: no limiter ever holds an email address.

/** Code requests one source address may make per 10 minutes. */
export const CODE_REQUEST_SOURCE_LIMIT = 20;
/** Codes SENT to one guest per 10 minutes. */
export const CODE_SENT_GUEST_LIMIT = 3;
/** Codes SENT by the whole service per hour. Only a code that is about to be sent spends it (A21). */
export const CODE_SENT_TOTAL_LIMIT = 600;
/** Code entries one source address may make per 10 minutes. */
export const VERIFY_SOURCE_LIMIT = 30;
/** Distinct addresses remembered by a per-source window; past it new ones share one count. */
const MAX_SOURCE_KEYS = 10_000;

let signInOffsetMs = 0;
const signInClock = (): number => Date.now() + signInOffsetMs;

const signInWindow = (limit: number, windowMs: number, maxKeys?: number): RateLimiter =>
  createSlidingWindowRateLimiter({ limit, windowMs, clock: signInClock, ...(maxKeys === undefined ? {} : { maxKeys }) });

export const codeRequestSourceLimiter = signInWindow(CODE_REQUEST_SOURCE_LIMIT, 600_000, MAX_SOURCE_KEYS);
export const codeSentGuestLimiter = signInWindow(CODE_SENT_GUEST_LIMIT, 600_000);
export const codeSentTotalLimiter = signInWindow(CODE_SENT_TOTAL_LIMIT, 3_600_000);
export const verifySourceLimiter = signInWindow(VERIFY_SOURCE_LIMIT, 600_000, MAX_SOURCE_KEYS);

/** Tests: forgets every sign-in window and the clock offset. */
export function resetSignInLimiters(): void {
  codeRequestSourceLimiter.reset();
  codeSentGuestLimiter.reset();
  codeSentTotalLimiter.reset();
  verifySourceLimiter.reset();
  signInOffsetMs = 0;
}

/** Tests: moves the clock of every sign-in window forward. */
export function advanceSignInLimitersForTests(ms: number): void {
  signInOffsetMs += ms;
}

// ─── Adds to a desk's list (specs/20261221-service-desk-portal T9; base security note A04) ────────────────────────────
// An add sends mail to an outside address, so a person may add only so many in a while.

/** Adds one person may make per 10 minutes, over every desk. */
export const GUEST_ADD_LIMIT = 60;

let guestAddOffsetMs = 0;

export const guestAddLimiter: RateLimiter = createSlidingWindowRateLimiter({
  limit: GUEST_ADD_LIMIT,
  windowMs: 600_000,
  clock: () => Date.now() + guestAddOffsetMs,
});

/** Tests: forgets every add window and the clock offset. */
export function resetGuestAddLimiter(): void {
  guestAddLimiter.reset();
  guestAddOffsetMs = 0;
}

/** Tests: moves the clock of the add window forward. */
export function advanceGuestAddLimiterForTests(ms: number): void {
  guestAddOffsetMs += ms;
}

// ─── What a signed-in guest may write (specs/20261221-service-desk-portal T12; D46, R-B6) ─────────────────────────────
// Per guest id, over all their desks: what may be written in a sliding hour, and how many writes may be under way at the
// same time (T35, R-S1). Tickets of an external application do not count here.

export const GUEST_WRITE_WINDOW_MS = 3_600_000;
/** Ticket creations per guest per hour, a guest's own retry included. */
export const GUEST_CREATION_LIMIT = 20;
/** Files declared (in a creation or added) and upload links renewed, together, per guest per hour. */
export const GUEST_FILE_LIMIT = 60;

let guestWriteOffsetMs = 0;
const guestWriteClock = (): number => Date.now() + guestWriteOffsetMs;

const guestWindow = (limit: number): RateLimiter =>
  createSlidingWindowRateLimiter({ limit, windowMs: GUEST_WRITE_WINDOW_MS, clock: guestWriteClock });

export const guestCreationLimiter = guestWindow(GUEST_CREATION_LIMIT);
export const guestFileLimiter = guestWindow(GUEST_FILE_LIMIT);

export interface GuestWrite {
  /** 1 for a ticket creation, 0 for a file or a link alone. */
  readonly creations: 0 | 1;
  readonly files: number;
}

export type GuestWriteAdmission =
  | { readonly admitted: true }
  | {
      readonly admitted: false;
      /** Which window makes the guest wait longest. */
      readonly scope: "creations" | "files";
      readonly retryAfterSeconds: number;
    };

/**
 * Whether the guest may make this write. Both windows are looked at first and spent only when both have room, with no
 * `await` in between, so writes that arrive together cannot pass the limit. A refused write records nothing.
 */
export function admitGuestWrite(guestId: string, write: GuestWrite): GuestWriteAdmission {
  const now = guestWriteClock();
  const windows = [
    { scope: "creations" as const, limiter: guestCreationLimiter, cost: write.creations },
    { scope: "files" as const, limiter: guestFileLimiter, cost: write.files },
  ].filter((window) => window.cost > 0);

  const refused = windows
    .map((window) => ({ scope: window.scope, ...window.limiter.peek(guestId, now, window.cost) }))
    .filter((answer) => !answer.allowed)
    .sort((a, b) => b.retryAfterMs - a.retryAfterMs)[0];
  if (refused) {
    return { admitted: false, scope: refused.scope, retryAfterSeconds: Math.max(1, Math.ceil(refused.retryAfterMs / 1000)) };
  }
  for (const window of windows) window.limiter.consume(guestId, now, window.cost);
  return { admitted: true };
}

/**
 * Writes of one guest under way at the same time, over all their desks and every write route (R-S1). A write holds one of
 * activities-api's 10 database connections while it waits for the ticket's row or the bucket, so one guest's requests sent
 * together would otherwise take them all. Not a window: a place is held for as long as the request lasts.
 */
export const GUEST_WRITES_AT_ONCE = 3;

/** Places taken, by guest id; a guest with none has no entry. In process, like the windows above. */
const guestWritesUnderWay = new Map<string, number>();

/**
 * Takes one of the guest's places, or answers `null` when all are taken. The caller calls the answer when its request has
 * ended, however it ended; a second call does nothing. No `await` between the look and the take.
 */
export function takeGuestWritePlace(guestId: string): (() => void) | null {
  const taken = guestWritesUnderWay.get(guestId) ?? 0;
  if (taken >= GUEST_WRITES_AT_ONCE) return null;
  guestWritesUnderWay.set(guestId, taken + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (guestWritesUnderWay.get(guestId) ?? 0) - 1;
    if (left > 0) guestWritesUnderWay.set(guestId, left);
    else guestWritesUnderWay.delete(guestId);
  };
}

/** Tests: forgets both guest windows, the places taken and the clock offset. */
export function resetGuestWriteLimiters(): void {
  guestCreationLimiter.reset();
  guestFileLimiter.reset();
  guestWritesUnderWay.clear();
  guestWriteOffsetMs = 0;
}

/** Tests: moves the clock of both guest windows forward. */
export function advanceGuestWriteLimitersForTests(ms: number): void {
  guestWriteOffsetMs += ms;
}

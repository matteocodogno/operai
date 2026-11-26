/**
 * `CalendarAccess`: the ONLY caller of the Google Calendar client, and the ONLY place that decides whom to impersonate
 * (specs/20261126-meeting-scheduling plan.md § Architecture and § Google client; ADR 20261126-calendar-events-are-made-as-the-caller-
 * through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite; AC-1.9, AC-8.4, AC-8.5).
 *
 * The rules, each one structural rather than a convention:
 *
 *   1. A subject comes from exactly two sources.
 *        - A request: `forRequest(c)` reads the `email` the JWT middleware verified (`c.get("email")`). No route hands over an
 *          address, and there is no method that takes one for a request.
 *        - A job: `forOrganiser(row.organiserEmail)`, the address stored on a `calendar_event` / `calendar_channel` row that the
 *          same person created.
 *      `forCaller` is the request path with the identity already in hand (tests, and code that was given the verified identity);
 *      `access.static.test.ts` bans it, and any other way to name a subject, from production sources.
 *   2. The subject's domain must be in `MEETINGS_CALENDAR_DOMAINS` (exact host, no subdomain, no look-alike). Outside it the call is
 *      `not_available` and Google is not called, not even for a token.
 *   3. Only `calendars/primary` of the subject. This module builds no calendar id. `freeBusy` reads colleagues' availability AS THE
 *      CALLER (the caller is the subject, the colleagues are items), never as a colleague, and only in-domain addresses are asked.
 *   4. Per subject at most 5 Google calls in flight; the sixth waits (a bounded queue: past it the call fails `unavailable` at once,
 *      the same transient the job runner retries).
 *   5. A request session counts its caller's availability and Calendar-page calls in sliding windows (20 and 30 per minute) and
 *      throws `CalendarRateLimitedError` (a 429 problem carrying `retryAfter` seconds) past them, before any Google call. A job's
 *      organiser session has none.
 *   6. Failures are the closed `CalendarError` set. Anything else a client throws (a bug, a library error that might carry an
 *      address or a Google message) is turned into `unavailable` here, with a log line naming only the error class.
 *
 * Provider: `MEETINGS_CALENDAR_PROVIDER=real|fake` (fake refused in production by `env.ts`, and again here). Nothing reaches Google
 * unless the provider is `real` and the Railway secret is present; a missing or unreadable one is a client that answers
 * `not_available` to everything, never a crash at import and never a call.
 */

import type { Context } from "hono";
import { env } from "../lib/env";
import { ProblemError } from "../lib/problem";
import { parseServiceAccountKey } from "../lib/residency";
import {
  CalendarError,
  type CalendarClient,
  type CalendarMethod,
  type FreeBusyInput,
  type FreeBusyResult,
} from "./calendarClient";
import { createFakeGoogleCalendar } from "./fakeGoogleCalendar";
import { createGoogleCalendar } from "./googleCalendar";
import { createCalendarRateLimits, type CalendarRateLimits, type RateKind } from "./rateLimit";

// ─── Limits ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Google calls in flight per subject (plan § Quotas and rate limits). */
export const MAX_IN_FLIGHT_PER_SUBJECT = 5;
/** Calls waiting behind them; past this a call fails `unavailable` immediately instead of queueing without bound. */
export const MAX_QUEUED_PER_SUBJECT = 50;

// ─── Errors ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A request session exceeded its per-minute window. Rendered as 429 by the app's problem handler if nothing catches it. */
export class CalendarRateLimitedError extends ProblemError {
  constructor(
    readonly kind: RateKind,
    /** Whole seconds (at least 1) to wait; the route sends it as `Retry-After`. */
    readonly retryAfter: number,
  ) {
    super({ status: 429, code: "rate_limited", detail: "Too many calendar requests; try again shortly", extras: { retryAfter } });
    this.name = "CalendarRateLimitedError";
  }
}

// ─── Domain rule ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** One `@`, a plain local part, a plain ASCII host. Nothing that could be read two ways. */
const MAILBOX = /^[^\s@<>()\\,;:"[\]]+@([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/;

export const normaliseEmail = (email: string): string => email.trim().toLowerCase();

/** True for `local@host` with `host` exactly one of `domains` (lower-cased, no subdomain match, no suffix match). */
export function isInCalendarDomain(email: string, domains: readonly string[]): boolean {
  const match = MAILBOX.exec(normaliseEmail(email));
  if (!match) return false;
  const host = match[1] as string;
  return domains.some((d) => d.trim().toLowerCase() === host);
}

// ─── Per-subject semaphore ───────────────────────────────────────────────────────────────────────────────────────────

class Gate {
  private inFlight = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly max: number,
    private readonly maxQueued: number,
  ) {}

  get idle(): boolean {
    return this.inFlight === 0 && this.waiting.length === 0;
  }

  async acquire(): Promise<() => void> {
    if (this.inFlight < this.max) {
      this.inFlight++;
    } else {
      if (this.waiting.length >= this.maxQueued) throw new CalendarError("unavailable");
      // The slot is handed over by `release`, which keeps `inFlight` unchanged for the next in line.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.inFlight--;
    };
  }
}

// ─── The session ─────────────────────────────────────────────────────────────────────────────────────────────────────

type WithoutSubject<F> = F extends (subject: string, ...args: infer A) => infer R ? (...args: A) => R : never;

type SessionMethods = { readonly [K in keyof CalendarClient]: WithoutSubject<CalendarClient[K]> };

/** Every `CalendarClient` method with the subject already decided. */
export type CalendarSession = SessionMethods & {
  /** The lower-cased subject: what an `organiserEmail` column stores. Not a way to change it. */
  readonly email: string;
  /** The Operai user id of a request session (the rate-limit key); absent on a job's organiser session. */
  readonly callerId: string | undefined;
  /** Whether the subject's domain is allowed. `false`: every call is `not_available` and reaches no one. */
  readonly inDomain: boolean;
};

export interface VerifiedCaller {
  /** `sub` of the verified JWT. */
  readonly userId: string;
  /** `email` of the verified JWT. */
  readonly email: string;
}

export interface CalendarAccess {
  /** The request path: the identity the JWT middleware verified, read from the context it set it on. */
  forRequest(c: Context): CalendarSession;
  /** The request path with the verified identity in hand. Production code uses `forRequest`; the static test bans this one. */
  forCaller(caller: VerifiedCaller): CalendarSession;
  /** The job path: the `organiserEmail` stored on the row. Never an address from a body or a query. */
  forOrganiser(organiserEmail: string): CalendarSession;
  /** Subjects with a call in flight or waiting (for tests: an idle subject leaves no entry). */
  trackedSubjects(): number;
}

export interface CalendarAccessOptions {
  readonly client: CalendarClient;
  /** Default: `MEETINGS_CALENDAR_DOMAINS`. */
  readonly domains?: readonly string[];
  /** Default: the plan's two windows on the real clock. */
  readonly limits?: CalendarRateLimits;
  readonly maxInFlight?: number;
  readonly maxQueued?: number;
}

export function createCalendarAccess(options: CalendarAccessOptions): CalendarAccess {
  const client = options.client;
  const domains = (options.domains ?? env.MEETINGS_CALENDAR_DOMAINS).map((d) => d.trim().toLowerCase()).filter((d) => d !== "");
  const limits = options.limits ?? createCalendarRateLimits();
  const maxInFlight = options.maxInFlight ?? MAX_IN_FLIGHT_PER_SUBJECT;
  const maxQueued = options.maxQueued ?? MAX_QUEUED_PER_SUBJECT;
  const gates = new Map<string, Gate>();

  const consume = (kind: RateKind, callerId: string | undefined): void => {
    if (callerId === undefined) return;
    const decision = limits.consume(kind, callerId);
    if (!decision.allowed) throw new CalendarRateLimitedError(kind, decision.retryAfter);
  };

  /** The one choke point: domain, window, semaphore, closed errors. `fn` is the only code that touches the client. */
  async function run<T>(subject: string, callerId: string | undefined, rate: RateKind | null, fn: () => Promise<T>): Promise<T> {
    if (!isInCalendarDomain(subject, domains)) throw new CalendarError("not_available");
    if (rate !== null) consume(rate, callerId);

    let gate = gates.get(subject);
    if (!gate) {
      gate = new Gate(maxInFlight, maxQueued);
      gates.set(subject, gate);
    }
    let release: () => void;
    try {
      release = await gate.acquire();
    } catch (error) {
      if (gate.idle && gates.get(subject) === gate) gates.delete(subject);
      throw error;
    }
    try {
      return await fn();
    } catch (error) {
      if (error instanceof CalendarError) throw error;
      // Not a closed failure: a client bug or a library error that may carry an address or Google's text. Name the class only.
      console.error(`[calendar] unexpected client failure class=${error instanceof Error ? error.constructor.name : typeof error}`);
      throw new CalendarError("unavailable");
    } finally {
      release();
      if (gate.idle && gates.get(subject) === gate) gates.delete(subject);
    }
  }

  function session(rawSubject: string, callerId: string | undefined): CalendarSession {
    const subject = normaliseEmail(rawSubject);
    const inDomain = isInCalendarDomain(subject, domains);
    const go = <T>(rate: RateKind | null, fn: () => Promise<T>): Promise<T> => run(subject, callerId, rate, fn);

    /**
     * Availability of colleagues, asked as the subject. Only well-formed in-domain addresses go to Google; any other item comes
     * back as an unknown row (`errors[]`), which is what the route shows as "unknown" (AC-8.5). With nothing left to ask, no call.
     */
    async function freeBusyAsSubject(input: FreeBusyInput): Promise<FreeBusyResult> {
      if (!inDomain) throw new CalendarError("not_available");
      const asked = [...new Set(input.calendars.map((c) => normaliseEmail(String(c))))];
      const askable = asked.filter((c) => isInCalendarDomain(c, domains));

      const answered = new Map<string, FreeBusyResult["calendars"][string]>();
      if (askable.length > 0) {
        const result = await go("availability", () => client.freeBusy(subject, { ...input, calendars: askable }));
        for (const id of askable) {
          // Only what was asked comes back (a row for any other calendar is ignored); a missing row is unknown.
          answered.set(id, result.calendars[id] ?? { busy: [], errors: [{ domain: "global", reason: "notFound" }] });
        }
      } else {
        // Nothing to ask Google, but the caller did ask: it counts.
        consume("availability", callerId);
      }
      const calendars: Record<string, FreeBusyResult["calendars"][string]> = {};
      for (const id of asked) calendars[id] = answered.get(id) ?? { busy: [], errors: [{ domain: "operai", reason: "notInDomain" }] };
      return { calendars };
    }

    const methods: SessionMethods = {
      insertEvent: (input) => go(null, () => client.insertEvent(subject, input)),
      getEvent: (eventId) => go(null, () => client.getEvent(subject, eventId)),
      patchEvent: (eventId, input) => go(null, () => client.patchEvent(subject, eventId, input)),
      deleteEvent: (eventId, sendUpdates) => go(null, () => client.deleteEvent(subject, eventId, sendUpdates)),
      listEvents: (input) => go(null, () => client.listEvents(subject, input)),
      listWindow: (input) => go("events", () => client.listWindow(subject, input)),
      watchEvents: (input) => go(null, () => client.watchEvents(subject, input)),
      stopChannel: (channel) => go(null, () => client.stopChannel(subject, channel)),
      freeBusy: freeBusyAsSubject,
    };

    return Object.freeze({ ...methods, email: subject, callerId, inDomain });
  }

  return {
    forRequest(c) {
      const email = c.get("email") as unknown;
      const userId = c.get("userId") as unknown;
      return session(typeof email === "string" ? email : "", typeof userId === "string" && userId !== "" ? userId : undefined);
    },
    forCaller: (caller) => session(caller.email, caller.userId),
    forOrganiser: (organiserEmail) => session(organiserEmail, undefined),
    trackedSubjects: () => gates.size,
  };
}

// ─── Provider choice ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface CalendarProviderConfig {
  readonly provider: "real" | "fake";
  /** `MEETINGS_CALENDAR_SA_KEY`: base64 of the calendar service account's JSON. SECRET: never logged. */
  readonly serviceAccount?: string | undefined;
  readonly scopes: readonly string[];
  readonly nodeEnv: "development" | "production" | "test";
}

/** A client that reaches no one: the answer to a `real` provider with no usable secret. */
const unreachableClient = (): CalendarClient => {
  const refuse = async (): Promise<never> => {
    throw new CalendarError("not_available");
  };
  const methods = {
    insertEvent: refuse,
    getEvent: refuse,
    patchEvent: refuse,
    deleteEvent: refuse,
    listEvents: refuse,
    listWindow: refuse,
    watchEvents: refuse,
    stopChannel: refuse,
    freeBusy: refuse,
  } satisfies Record<CalendarMethod, () => Promise<never>>;
  return methods;
};

export function buildCalendarClient(config: CalendarProviderConfig): CalendarClient {
  if (config.provider === "fake") {
    if (config.nodeEnv === "production") throw new Error("MEETINGS_CALENDAR_PROVIDER=fake is refused in production");
    return createFakeGoogleCalendar();
  }
  if (config.serviceAccount === undefined) {
    console.warn("[calendar] MEETINGS_CALENDAR_SA_KEY is not set: calendar calls are not available");
    return unreachableClient();
  }
  const parsed = parseServiceAccountKey(config.serviceAccount, undefined);
  if (parsed.error !== undefined) {
    // The message names the variable, never a value.
    console.error(`[calendar] ${parsed.error.replaceAll("MEETINGS_GCP_SERVICE_ACCOUNT_KEY", "MEETINGS_CALENDAR_SA_KEY")}: calendar calls are not available`);
    return unreachableClient();
  }
  return createGoogleCalendar({ key: parsed.key, scopes: config.scopes });
}

let shared: CalendarAccess | null = null;

/** The process's access, built on first use from the environment. */
export function getCalendarAccess(): CalendarAccess {
  shared ??= createCalendarAccess({
    client: buildCalendarClient({
      provider: env.MEETINGS_CALENDAR_PROVIDER,
      serviceAccount: env.MEETINGS_CALENDAR_SA_KEY,
      scopes: env.MEETINGS_CALENDAR_SCOPES,
      nodeEnv: env.NODE_ENV,
    }),
  });
  return shared;
}

/** Tests only: `access` replaces the process's one, `null` forgets it (the next `getCalendarAccess` rebuilds from the environment). */
export function setCalendarAccessForTests(access: CalendarAccess | null): void {
  shared = access;
}

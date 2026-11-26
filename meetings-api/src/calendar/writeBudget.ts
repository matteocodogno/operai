/**
 * The per-user write budget of the four scheduling writes (specs/20261126-meeting-scheduling plan § Amendments during implementation, 6,
 * F7): create (`POST /meetings/schedule`), add to calendar (`POST /meetings/{id}/schedule`), change (`PATCH /meetings/{id}/schedule`)
 * and cancel (`POST /meetings/{id}/cancel`), all counted together per caller (the Operai user id, never an address):
 *
 *   - 10 calls per minute and 60 per hour (sliding windows, `rateLimit.ts`);
 *   - 200 distinct external addresses newly invited per UTC day (`dailyCap.ts`); an address already on the meeting is not new.
 *
 * `DELETE /meetings/{id}` is never counted: removing one's own data never depends on a budget.
 *
 * The routes call `enforceWriteBudget` after the request is judged valid and before the service writes or calls Google, so a refused
 * call changes nothing. A refused call is answered `429 schedule_rate_limited` with `retryAfterSeconds` in the body (meetings-ui's
 * `requestJson` cannot read headers) and the `Retry-After` header. A replay of the same Idempotency-Key counts like any call.
 *
 * In-process, like the other calendar limits: a restart forgets it, and with N replicas the effective caps are N times larger (accepted).
 * The state hangs off the current `CalendarAccess`, so a test that installs a fresh access starts with a fresh budget.
 */

import { ProblemError } from "../lib/problem";
import { getCalendarAccess } from "./access";
import { type DailyCap, createDailyCap } from "./dailyCap";
import { type RateWindow, createRateWindow } from "./rateLimit";

export const WRITES_PER_MINUTE = 10;
export const WRITES_PER_HOUR = 60;
export const NEW_EXTERNALS_PER_DAY = 200;

export interface WriteBudgetOptions {
  /** Epoch milliseconds. Default: `Date.now`. */
  readonly now?: () => number;
}

export type WriteBudgetDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number; readonly reason: "minute" | "hour" | "externals" };

export interface WriteBudget {
  /** Counts one write for `userId` and `newExternals` (addresses not yet on the meeting); refused calls change nothing of the day's addresses. */
  consume(userId: string, newExternals: Iterable<string>): WriteBudgetDecision;
}

export function createWriteBudget(options: WriteBudgetOptions = {}): WriteBudget {
  const clock = options.now ? { now: options.now } : {};
  const minute: RateWindow = createRateWindow({ limit: WRITES_PER_MINUTE, windowMs: 60_000, ...clock });
  const hour: RateWindow = createRateWindow({ limit: WRITES_PER_HOUR, windowMs: 3_600_000, ...clock });
  const externals: DailyCap = createDailyCap({ limit: NEW_EXTERNALS_PER_DAY, ...clock });

  return {
    consume(userId, newExternals) {
      const perMinute = minute.consume(userId);
      if (!perMinute.allowed) return { allowed: false, retryAfterSeconds: perMinute.retryAfter, reason: "minute" };
      const perHour = hour.consume(userId);
      if (!perHour.allowed) return { allowed: false, retryAfterSeconds: perHour.retryAfter, reason: "hour" };
      const day = externals.consumeDistinct(userId, [...newExternals].map((e) => e.trim().toLowerCase()));
      if (!day.allowed) return { allowed: false, retryAfterSeconds: day.retryAfterSeconds, reason: "externals" };
      return { allowed: true };
    },
  };
}

const budgets = new WeakMap<object, WriteBudget>();
let override: WriteBudget | null = null;

/** Tests: a budget on a fake clock for every route (null: back to the per-`CalendarAccess` budgets). */
export function setWriteBudgetForTests(budget: WriteBudget | null): void {
  override = budget;
}

function currentBudget(): WriteBudget {
  if (override) return override;
  const access = getCalendarAccess();
  let budget = budgets.get(access);
  if (!budget) {
    budget = createWriteBudget();
    budgets.set(access, budget);
  }
  return budget;
}

/** The 429 of a refused write: `schedule_rate_limited`, `retryAfterSeconds` in the body and `Retry-After` in the header. */
export function scheduleRateLimited(path: string, retryAfterSeconds: number): Response {
  const res = new ProblemError({
    status: 429,
    code: "schedule_rate_limited",
    detail: "Too many scheduling changes; try again later",
    extras: { retryAfterSeconds },
  }).toResponse(path);
  res.headers.set("Retry-After", String(retryAfterSeconds));
  return res;
}

/** Counts a write for `userId`; the 429 response when it is over budget, otherwise null. */
export function enforceWriteBudget(path: string, userId: string, newExternals: Iterable<string> = []): Response | null {
  const decision = currentBudget().consume(userId, newExternals);
  return decision.allowed ? null : scheduleRateLimited(path, decision.retryAfterSeconds);
}

/** The addresses of a participant list's externals, lower-case (what the daily distinct count is made of). */
export function externalEmailsOf(participants: readonly { kind: string; email?: unknown }[]): string[] {
  const out: string[] = [];
  for (const p of participants) if (p.kind === "external" && typeof p.email === "string") out.push(p.email.trim().toLowerCase());
  return out;
}

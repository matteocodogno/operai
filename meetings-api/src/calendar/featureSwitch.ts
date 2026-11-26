/**
 * The calendar feature switch and the guard stacks of every calendar route (specs/20261126-meeting-scheduling
 * T8; plan.md § Architecture, AC-1.8, AC-5.8, AC-8.1).
 *
 * `MEETINGS_CALENDAR=off` (the default) makes the code ship dark: every calendar route answers the 404 of a
 * path that does not exist, BEFORE any authentication (so a token or its absence says nothing about the
 * switch), and no job of the seven new kinds is ever enqueued (`assertJobKindEnabled`, called by `enqueueJob`).
 *
 * Every calendar route takes ONE of the stacks below as its `createRoute({ middleware })`, never
 * `router.use("*")` (src/auth/guards.ts). The gate is the first element of each, so a filler task that keeps
 * the stack keeps the switch.
 *
 *   calendarUser          gate + JWT + live resolve (503 on an outage) + `meetings:access`, 403
 *                         `meetings_access_required`. A route that is about no one meeting.
 *   calendarMeetingControl gate + JWT + live resolve; the handler then opens the meeting (404 for a stranger,
 *                         the identical answer for a missing id) and applies `assertCreatorControl`, in the
 *                         plan's order, exactly as the other creator-control routes (meetings/caller.ts).
 *   calendarMeetingRead   gate + JWT + a never-refusing resolve; the handler applies visibility (selfScoped).
 *   calendarSignedIn      the same as `calendarMeetingRead`: any signed-in user (`POST /meetings/lookup`).
 *   calendarWebhook       gate + a 1 KiB body limit. NO Operai authentication: Google calls it; the handler
 *                         verifies the channel (channel id + per-channel token), plan § Security.
 */

import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { MEETINGS_ACCESS, holds, selfScoped } from "../auth/guards";
import { authzMiddleware, type AuthzVariables } from "../auth/authz.middleware";
import { jwtMiddleware } from "../auth/jwt.middleware";
import { env } from "../lib/env";
import type { JobKind } from "../lib/generated/prisma/client";
import { problem } from "../lib/problem";

// ─── The switch ──────────────────────────────────────────────────────────────

let override: boolean | null = null;

/** Whether the calendar feature is on. Read per call, so a test can flip it (`setCalendarSwitchForTests`). */
export const calendarEnabled = (): boolean => (override ?? env.MEETINGS_CALENDAR === "on");

/** Tests only: `true` / `false` replaces the environment's value, `null` restores it. */
export function setCalendarSwitchForTests(on: boolean | null): void {
  override = on;
}

/** The job kinds that exist only for scheduling (T2). With the switch off none is enqueued. */
export const CALENDAR_JOB_KINDS = [
  "schedule_recovery",
  "calendar_sync",
  "calendar_reconcile",
  "calendar_channels",
  "calendar_deactivation",
  "meeting_reminder",
  "deliver_task_notice",
] as const satisfies readonly JobKind[];

const CALENDAR_JOB_KIND_SET: ReadonlySet<string> = new Set(CALENDAR_JOB_KINDS);

/** Thrown by `assertJobKindEnabled`; a code path that reaches it with the switch off is a bug, not a user error. */
export class CalendarSwitchedOffError extends Error {
  constructor(readonly kind: JobKind) {
    super(`calendar is switched off: no ${kind} job is enqueued`);
    this.name = "CalendarSwitchedOffError";
  }
}

/** Refuses a scheduling job kind while the switch is off (called by `enqueueJob`; the four original kinds always pass). */
export function assertJobKindEnabled(kind: JobKind): void {
  if (CALENDAR_JOB_KIND_SET.has(kind) && !calendarEnabled()) throw new CalendarSwitchedOffError(kind);
}

// ─── Answers ─────────────────────────────────────────────────────────────────

/** Byte for byte the answer of `app.notFound` in src/index.ts: a switched-off route is a route that does not exist. */
export const switchedOffResponse = (c: Context): Response =>
  c.json(
    {
      type: "https://httpstatuses.com/404",
      title: "Not Found",
      status: 404,
      detail: `${c.req.method} ${c.req.path} does not exist`,
      instance: c.req.path,
    },
    404,
  );

/** The handler of a route whose task has not landed yet: 501, never a partial behaviour. */
export const notImplementedYet = (c: Context): Response =>
  problem({ status: 501, detail: "This route is not implemented yet", code: "not_implemented" }, c.req.path);

// ─── Guard stacks ────────────────────────────────────────────────────────────

/** 404 for everyone while the switch is off. Runs before authentication. */
export const calendarGate: MiddlewareHandler = createMiddleware(async (c, next) => {
  if (!calendarEnabled()) return switchedOffResponse(c);
  return next();
});

/** 403 `meetings_access_required` unless the live resolve says the caller holds `meetings:access`. Runs after `authzMiddleware`. */
const requireAccessWithCode: MiddlewareHandler = createMiddleware<{ Variables: AuthzVariables }>(async (c, next) => {
  if (!holds(c, MEETINGS_ACCESS)) {
    return problem({ status: 403, detail: "You need access to Meetings to do this", code: "meetings_access_required" }, c.req.path);
  }
  return next();
});

export const calendarUser: MiddlewareHandler[] = [calendarGate, jwtMiddleware, authzMiddleware, requireAccessWithCode];
export const calendarMeetingControl: MiddlewareHandler[] = [calendarGate, jwtMiddleware, authzMiddleware];
export const calendarMeetingRead: MiddlewareHandler[] = [calendarGate, ...selfScoped];
export const calendarSignedIn: MiddlewareHandler[] = calendarMeetingRead;

// ─── The webhook's body limit ────────────────────────────────────────────────

/** The webhook ignores its body (plan § public webhook): anything above this is a 413. */
export const WEBHOOK_BODY_LIMIT_BYTES = 1024;

const tooLarge = (c: Context): Response => problem({ status: 413, detail: "Request body is too large" }, c.req.path);

/**
 * 413 above `WEBHOOK_BODY_LIMIT_BYTES`. The handler never reads the body, so a limit that only wraps the
 * stream (Hono's `bodyLimit` without a `Content-Length`) would never fire: the declared length is checked
 * first and the actual bytes are counted on a clone, stopping at the limit, so a missing or lying
 * `Content-Length` (chunked) is caught too and a huge body is never buffered.
 */
export const webhookBodyLimit: MiddlewareHandler = createMiddleware(async (c, next) => {
  const declared = c.req.header("content-length");
  if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > WEBHOOK_BODY_LIMIT_BYTES) return tooLarge(c);

  const body = c.req.raw.body;
  if (body !== null) {
    const reader = c.req.raw.clone().body!.getReader();
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > WEBHOOK_BODY_LIMIT_BYTES) {
          await reader.cancel().catch(() => {});
          return tooLarge(c);
        }
      }
    } catch {
      // The stream failed (e.g. the app-wide limit tripped mid-read): it was too large, or unreadable.
      return tooLarge(c);
    }
  }
  return next();
});

export const calendarWebhook: MiddlewareHandler[] = [calendarGate, webhookBodyLimit];

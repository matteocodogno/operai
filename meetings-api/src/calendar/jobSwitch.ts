/**
 * The calendar feature switch and the job-kind guard, with NO auth import (specs/20261126-meeting-scheduling T71, QE D1).
 *
 * `jobs/runner.ts` needs `assertJobKindEnabled`; if that lived next to the JWT middleware, a test file importing the runner before
 * its kit installed the JWKS mock would cache the real middleware and answer 401 everywhere when run alone. `featureSwitch.ts`
 * re-exports everything here.
 */

import { env } from "../lib/env";
import type { JobKind } from "../lib/generated/prisma/client";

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

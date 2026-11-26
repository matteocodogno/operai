/**
 * The two reminders of a scheduled meeting (specs/20261126-meeting-scheduling US-9, AC-9.1 to AC-9.4; plan.md § Reminders).
 *
 * `enqueueReminders` writes two one-shot `meeting_reminder` jobs, inside the caller's transaction (the scheduling
 * transaction, and again on every planned-time change):
 *
 *   start  runAfter = planned start                 -> `meeting_starting`      (AC-9.1)
 *   end    runAfter = planned end + 15 minutes      -> `meeting_not_recorded`  (AC-9.2)
 *
 * Nothing is written by time. The job only carries a token, `attemptId = "<start|end>:<plannedStart ISO>"`, and the
 * handler (`jobs/handlers/meetingReminder.ts`) re-derives whether the reminder is still due when it runs. A job whose
 * planned start is no longer the meeting's is superseded: a reschedule enqueues new jobs and the old ones become
 * no-ops, so nothing has to find and delete them (AC-9.3).
 *
 * The notification's `idempotencyKey` is a pure function of (meeting, kind, planned start), so a retry, a second
 * worker, or a re-enqueued job for the same planned start can never push a second copy (AC-9.4).
 */

import type { Prisma } from "../lib/generated/prisma/client";
import { enqueueJob } from "../jobs/runner";
import type { NotificationKind } from "../lib/notificationCopy";

export type ReminderPart = "start" | "end";

/** The end reminder is due this long after the planned end (AC-9.2). */
export const NOT_RECORDED_AFTER_MS = 15 * 60_000;

/** A reminder that notify-api could not take is retried for about half an hour, then given up (a stale "starts now" helps no one). */
export const REMINDER_MAX_ATTEMPTS = 6;
export const REMINDER_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 20 * 60_000] as const;

export const KIND_OF_PART = {
  start: "meeting_starting",
  end: "meeting_not_recorded",
} as const satisfies Record<ReminderPart, NotificationKind>;

/** The facts a reminder is derived from. */
export interface ReminderMeeting {
  readonly id: string;
  /** The planned start of a scheduled meeting. */
  readonly startsAt: Date;
  readonly plannedEndsAt: Date | null;
}

/** `"<start|end>:<plannedStart ISO>"`: the job's token, compared with the meeting's current planned start when it runs. */
export const reminderAttemptId = (part: ReminderPart, plannedStart: Date): string => `${part}:${plannedStart.toISOString()}`;

/** The inverse; null for anything that is not one of ours. */
export function parseReminderAttemptId(attemptId: string | null): { part: ReminderPart; plannedStart: Date } | null {
  const match = /^(start|end):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/.exec(attemptId ?? "");
  if (!match) return null;
  const plannedStart = new Date(match[2]!);
  return Number.isNaN(plannedStart.getTime()) ? null : { part: match[1] as ReminderPart, plannedStart };
}

/** When the part is due for a meeting with this planned time. `null` when it has no planned end (an end reminder needs one). */
export function reminderDueAt(part: ReminderPart, meeting: Pick<ReminderMeeting, "startsAt" | "plannedEndsAt">): Date | null {
  if (part === "start") return meeting.startsAt;
  return meeting.plannedEndsAt ? new Date(meeting.plannedEndsAt.getTime() + NOT_RECORDED_AFTER_MS) : null;
}

/**
 * notify-api's repeat-protection key: at most one notification per (meeting, kind, planned start), whatever happens to the
 * job (AC-9.4). Characters are within notify-api's `[A-Za-z0-9._:-]`: the id is a cuid, the kind has underscores, the
 * epoch is the planned start in milliseconds.
 */
export const reminderIdempotencyKey = (meetingId: string, kind: NotificationKind, plannedStart: Date): string =>
  `meeting-reminder:${meetingId}:${kind}:${plannedStart.getTime()}`;

/**
 * Enqueues both reminder jobs of a meeting. Call it inside the transaction that creates the schedule or changes its
 * planned time (never after it: a crash between them would leave a scheduled meeting that is never reminded). A meeting
 * without a planned end gets no reminders (it is not scheduled). Jobs for a past time are enqueued as they are and run
 * at once, which is the rule for a service that was down when the reminder fell due. Throws `CalendarSwitchedOffError`
 * with the switch off, as `enqueueJob` does for every calendar job.
 */
export async function enqueueReminders(tx: Prisma.TransactionClient, meeting: ReminderMeeting): Promise<string[]> {
  if (meeting.plannedEndsAt === null) return [];
  const ids: string[] = [];
  for (const part of ["start", "end"] as const) {
    ids.push(
      await enqueueJob(tx, {
        kind: "meeting_reminder",
        meetingId: meeting.id,
        attemptId: reminderAttemptId(part, meeting.startsAt),
        maxAttempts: REMINDER_MAX_ATTEMPTS,
        runAfter: reminderDueAt(part, meeting)!,
      }),
    );
  }
  return ids;
}

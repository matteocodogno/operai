import { reminderDueAt, reminderIdempotencyKey, parseReminderAttemptId, KIND_OF_PART, REMINDER_RETRY_DELAYS_MS, type ReminderPart } from "../../calendar/reminders";
import { db as defaultDb } from "../../lib/db";
import { deliverNotification, type DeliveryOutcome, type NotifyEvent } from "../../lib/notify";
import { PermanentJobError, TransientJobError, type JobHandler } from "../runner";
import { JOB_ACTOR } from "./processingNotice";

/**
 * `meeting_reminder` (specs/20261126-meeting-scheduling T14, US-9, AC-9.1 to AC-9.4; plan.md § Reminders).
 *
 * The job is a request to LOOK, not a statement of fact: when it runs it derives, from the rows, whether the reminder
 * is still due, and sends nothing unless it is. Every one of these ends the job quietly with nothing sent (AC-9.3):
 *
 *   - the meeting is gone (deleted), is not scheduled (no calendar event), or is not `draft` any more (recording
 *     started, processed, or `cancelled`);
 *   - its planned start is not the one in the job's `attemptId` (rescheduled: the new jobs carry the new time);
 *   - the reminder is not due yet by the meeting's CURRENT times (the end moved later: the new job fires at the new time);
 *   - it was already sent for this planned start (`calendar_event.reminderStartFor` / `reminderEndFor`).
 *
 * Otherwise it sends through notify-api to the creator with `idempotencyKey = meeting-reminder:<id>:<kind>:<planned
 * start epoch>`: a retry after a lost answer, or the same job on two workers, stores and pushes one notification
 * (AC-9.4). The `reminder*For` column is written afterwards, in the job's own claim (`ctx.commit`), as a record for
 * tests and support only: the key, not the column, is what makes it once.
 *
 * notify-api unreachable, throttled or failing is retried (6 attempts over about half an hour, then the job fails and
 * a closed code is logged); a refusal that repeating cannot fix fails at once. Logs name the kind and the code only:
 * never the title (the runner logs ids and codes, AC-4.10).
 */

export interface MeetingReminderDeps {
  readonly db?: typeof defaultDb;
  readonly now?: () => Date;
  /** Default: `deliverNotification` (the wired notifier; the recording fake of a test). */
  readonly deliver?: (event: NotifyEvent) => Promise<DeliveryOutcome>;
}

export function createMeetingReminder(deps: MeetingReminderDeps = {}): JobHandler {
  const db = deps.db ?? defaultDb;
  const now = deps.now ?? (() => new Date());
  const deliver = deps.deliver ?? deliverNotification;

  return async (ctx) => {
    const token = parseReminderAttemptId(ctx.attemptId);
    const meetingId = ctx.job.meetingId;
    if (!token || !meetingId) throw new PermanentJobError("bad_reminder_job");
    const { part, plannedStart } = token;

    const meeting = await db.meeting.findUnique({
      where: { id: meetingId },
      select: {
        id: true,
        title: true,
        status: true,
        startsAt: true,
        plannedEndsAt: true,
        cancelledAt: true,
        creatorUserId: true,
        calendarEvent: { select: { reminderStartFor: true, reminderEndFor: true } },
      },
    });
    // Deleted, never scheduled, cancelled, or already past `draft`: nothing to remind about (AC-9.3).
    if (!meeting || !meeting.calendarEvent || meeting.status !== "draft" || meeting.cancelledAt !== null) return;
    // Rescheduled since this job was enqueued: its replacement carries the new planned start (AC-9.3).
    if (meeting.startsAt.getTime() !== plannedStart.getTime()) return;
    // Not due by the CURRENT times (an end moved later leaves the old job early; the new one fires on time).
    const dueAt = reminderDueAt(part, meeting);
    if (dueAt === null || now().getTime() < dueAt.getTime()) return;
    // Already sent for this planned start (a retry after the record was written, or the twin job of a re-enqueue).
    const sentFor = part === "start" ? meeting.calendarEvent.reminderStartFor : meeting.calendarEvent.reminderEndFor;
    if (sentFor !== null && sentFor.getTime() === plannedStart.getTime()) return;

    const kind = KIND_OF_PART[part];
    const outcome = await deliver({
      kind,
      meetingId: meeting.id,
      meetingTitle: meeting.title,
      actorId: JOB_ACTOR,
      recipientIds: [meeting.creatorUserId],
      idempotencyKey: reminderIdempotencyKey(meeting.id, kind, plannedStart),
    });
    if (outcome === "refused") throw new PermanentJobError("notify_refused");
    if (outcome === "retry") {
      throw new TransientJobError("notify_unavailable", retryDelay(ctx.attempt));
    }

    await recordSent(ctx, part, meeting.id, plannedStart);
  };
}

const retryDelay = (attempt: number): number =>
  REMINDER_RETRY_DELAYS_MS[Math.min(attempt - 1, REMINDER_RETRY_DELAYS_MS.length - 1)] ?? REMINDER_RETRY_DELAYS_MS[0];

/** The support record. Failing to write it must not fail a job whose notification went out: the key already guards a repeat. */
async function recordSent(
  ctx: Parameters<JobHandler>[0],
  part: ReminderPart,
  meetingId: string,
  plannedStart: Date,
): Promise<void> {
  try {
    await ctx.commit((tx) =>
      tx.calendarEvent.updateMany({
        where: { meetingId },
        data: part === "start" ? { reminderStartFor: plannedStart } : { reminderEndFor: plannedStart },
      }),
    );
  } catch {
    console.warn(`[reminders] could not record a sent ${part} reminder meeting=${meetingId}`);
  }
}

export const meetingReminder: JobHandler = createMeetingReminder();

import { db } from "../../lib/db";
import { attemptTaskNoticeDelivery, taskNoticeRetryDelayMs } from "../../calendar/taskNotices";
import { PermanentJobError, TransientJobError, type JobHandler } from "../runner";

/**
 * Delivers one `task_meeting_notice` row to activities-api until it is delivered (specs/20261126-meeting-scheduling T13, AC-6.6,
 * AC-10.2; plan.md § Tasks). The job was queued with the row, in the change's transaction; each failure re-queues it through the
 * runner (`TransientJobError` with the schedule's delay: 1 m, 5 m, 30 m, 2 h, then every 6 h) and its attempt cap is effectively
 * unlimited, so nothing but delivery ends it. A 422 (the body is refused for good) fails the job at once and leaves the row, with
 * its last error code, for an operator.
 *
 * It does not need the meeting: the row carries everything and the meeting may be deleted already. A row that is gone was
 * delivered by an earlier claim (a re-claimed lease runs the same job twice; activities-api applies by seq, so a duplicate is harmless).
 */
export const deliverTaskNotice: JobHandler = async (ctx) => {
  const noticeId = ctx.job.noticeId;
  if (!noticeId) return;

  const row = await db.taskMeetingNotice.findUnique({ where: { id: noticeId } });
  if (!row) return;

  const result = await attemptTaskNoticeDelivery(row);
  if (result.state === "delivered") return;
  if (result.permanent) throw new PermanentJobError(result.code);
  throw new TransientJobError(result.code, taskNoticeRetryDelayMs(ctx.attempt));
};

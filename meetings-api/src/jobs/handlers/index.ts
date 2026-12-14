import { db } from "../../lib/db";
import { env } from "../../lib/env";
import type { JobKind } from "../../lib/generated/prisma/client";
import { createRunner, type JobHandler, type Runner } from "../runner";
import { startSingletons } from "../singletons";
import { calendarChannels } from "./calendarChannels";
import { calendarDeactivation } from "./calendarDeactivation";
import { calendarReconcile } from "./calendarReconcile";
import { calendarSync } from "./calendarSync";
import { deliverHostNotice } from "./deliverHostNotice";
import { deliverHoursNotice } from "./deliverHoursNotice";
import { deliverTaskNotice } from "./deliverTaskNotice";
import { meetingReminder } from "./meetingReminder";
import { prepareAudio } from "./prepareAudio";
import { scheduleRecovery } from "./scheduleRecovery";
import { summarize } from "./summarize";
import { transcribe } from "./transcribe";

/** One handler per job kind (ADR 20261104-durable-job-runner-work-queued-state-derived). Each scheduling kind lives in its own file (T8 scaffold); its task replaces that file's stub and never edits this table. */
export const handlers: Record<JobKind, JobHandler> = {
  prepare_audio: prepareAudio,
  transcribe,
  summarize,
  deliver_host_notice: deliverHostNotice,
  schedule_recovery: scheduleRecovery,
  calendar_sync: calendarSync,
  calendar_reconcile: calendarReconcile,
  calendar_channels: calendarChannels,
  calendar_deactivation: calendarDeactivation,
  meeting_reminder: meetingReminder,
  deliver_task_notice: deliverTaskNotice,
  deliver_hours_notice: deliverHoursNotice,
};

/**
 * Starts the worker loop inside this process (`MEETINGS_WORKER` on or only) with a dedicated
 * LISTEN connection, and drains on SIGTERM: stop claiming, let running work finish within
 * Railway's grace period. Returns `null` when the worker is switched off.
 */
export async function startWorker(): Promise<Runner | null> {
  if (env.MEETINGS_WORKER === "off") return null;
  const runner = createRunner({ db, handlers, listenUrl: env.DATABASE_URL });
  await runner.start();
  // The periodic duties (channels, reconcile, deactivation): created here, only with MEETINGS_CALENDAR=on.
  await startSingletons();
  process.once("SIGTERM", () => {
    console.log("[jobs] SIGTERM: draining");
    void runner.stop().then(() => process.exit(0));
  });
  return runner;
}

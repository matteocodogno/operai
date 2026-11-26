-- specs/20261126-meeting-scheduling T33 (plan § Data model, activities-api). Additive only.

-- AlterTable
ALTER TABLE "activity" ADD COLUMN "meetingScheduled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "meetingCancelled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "task_scheduled_meeting" (
    "meetingId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "plannedStart" TIMESTAMP(3) NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_scheduled_meeting_pkey" PRIMARY KEY ("meetingId")
);

-- CreateTable
CREATE TABLE "task_meeting_state" (
    "meetingId" TEXT NOT NULL,
    "lastSeq" INTEGER NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_meeting_state_pkey" PRIMARY KEY ("meetingId")
);

-- CreateIndex
CREATE INDEX "task_scheduled_meeting_taskId_plannedStart_idx" ON "task_scheduled_meeting"("taskId", "plannedStart");

-- AddForeignKey
ALTER TABLE "task_scheduled_meeting" ADD CONSTRAINT "task_scheduled_meeting_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── CHECK constraints ───────────────────────────────────────────────────────

-- A company-hosted meeting (a crm activity with no deal, AC-6.4): "activity_host_shape" (init) constrains a crm activity only to
-- pre_sales on a company and puts no condition on "dealId", so a meeting with "dealId" NULL already satisfies it; nothing to relax
-- (db.constraints.test.ts pins it). The projects arm still refuses a contact, a deal or a meeting.

-- The two flags exist only on a meeting activity (false elsewhere).
ALTER TABLE "activity" DROP CONSTRAINT "activity_meeting_id_only_on_meetings";
ALTER TABLE "activity"
  ADD CONSTRAINT "activity_meeting_id_only_on_meetings"
    CHECK (("meetingId" IS NULL OR "type" = 'meeting')
       AND ("type" = 'meeting' OR ("meetingScheduled" = false AND "meetingCancelled" = false)));

-- AC-15.4: a reminder is recorded as sent only after notify-api took it. An attempt in flight holds a lease
-- ("reminderClaimedAt", expires, so a crash lets the turn be tried again); consecutive failures back off.
ALTER TABLE "assignment" ADD COLUMN "reminderClaimedAt" TIMESTAMP(3);
ALTER TABLE "assignment" ADD COLUMN "reminderFailures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "assignment" ADD COLUMN "reminderRetryAt" TIMESTAMP(3);
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_reminder_failures_nonnegative" CHECK ("reminderFailures" >= 0);

-- Meeting scheduling, part 1 of 2 (specs/20261126-meeting-scheduling plan.md § Data model).
-- Enum additions only: Postgres cannot use a value added to an enum in the same transaction that adds it,
-- so everything that references these values is in the next migration, 20261126120100_meeting_scheduling.
ALTER TYPE "MeetingStatus" ADD VALUE 'cancelled';
ALTER TYPE "NoticeEvent" ADD VALUE 'cancelled';
ALTER TYPE "JobKind" ADD VALUE 'schedule_recovery';
ALTER TYPE "JobKind" ADD VALUE 'calendar_sync';
ALTER TYPE "JobKind" ADD VALUE 'calendar_reconcile';
ALTER TYPE "JobKind" ADD VALUE 'calendar_channels';
ALTER TYPE "JobKind" ADD VALUE 'calendar_deactivation';
ALTER TYPE "JobKind" ADD VALUE 'meeting_reminder';
ALTER TYPE "JobKind" ADD VALUE 'deliver_task_notice';

-- specs/20261112-meeting-hours (T8), part 1 of 2: `JobKind` gains `deliver_hours_notice`.
-- Enum addition only: Postgres cannot use a value added to an enum in the transaction that adds it, and the release
-- backfill of the next migration, 20261214100100_hours_notice, inserts jobs of this kind. Appended with ADD VALUE, never
-- by replacing the type: a replacement lists the values it knows, and on a database that already holds values added
-- later on main (20261126120000_scheduling_enums) it would drop them or fail the cast.
ALTER TYPE "JobKind" ADD VALUE 'deliver_hours_notice';

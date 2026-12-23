-- Tier 1 completed: TRUNCATE is refused on the append-only tables too (a row trigger does not fire on TRUNCATE), and
-- office changes get an audit table with the same guarantees.
CREATE FUNCTION "inventory_no_truncate"() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only and cannot be truncated', TG_TABLE_NAME
    USING ERRCODE = 'raise_exception';
END;
$$ LANGUAGE plpgsql;

CREATE TYPE "OfficeChangeAction" AS ENUM ('created', 'renamed', 'entity_changed', 'archived', 'restored');

CREATE TABLE "office_change" (
    "id" TEXT NOT NULL,
    "officeId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "action" "OfficeChangeAction" NOT NULL,
    "changes" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "office_change_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "office_change_officeId_at_idx" ON "office_change"("officeId", "at");
ALTER TABLE "office_change" ADD CONSTRAINT "office_change_officeId_fkey" FOREIGN KEY ("officeId") REFERENCES "office"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "office_change_no_update" BEFORE UPDATE ON "office_change"
  FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();
CREATE TRIGGER "office_change_no_delete" BEFORE DELETE ON "office_change"
  FOR EACH ROW EXECUTE FUNCTION "inventory_append_only"();

CREATE TRIGGER "depreciation_rule_no_truncate" BEFORE TRUNCATE ON "depreciation_rule"
  FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();
CREATE TRIGGER "fiscal_year_no_truncate" BEFORE TRUNCATE ON "fiscal_year"
  FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();
CREATE TRIGGER "asset_year_figure_no_truncate" BEFORE TRUNCATE ON "asset_year_figure"
  FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();
CREATE TRIGGER "asset_event_no_truncate" BEFORE TRUNCATE ON "asset_event"
  FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();
CREATE TRIGGER "office_change_no_truncate" BEFORE TRUNCATE ON "office_change"
  FOR EACH STATEMENT EXECUTE FUNCTION "inventory_no_truncate"();

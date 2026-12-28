-- specs/20261221-service-desk AC-6.1, AC-6.6: a ticket is a project task carrying the id of the desk guest who owns it.
-- The mark is set when the task is created and never changes (D13).
ALTER TABLE activity ADD COLUMN "ticketGuestId" TEXT;
ALTER TABLE activity ADD CONSTRAINT activity_ticket_shape CHECK (
  "ticketGuestId" IS NULL
  OR ("hostApp" = 'projects' AND "hostType" = 'project' AND type = 'task'
      AND length("ticketGuestId") BETWEEN 1 AND 64)) NOT VALID;
ALTER TABLE activity VALIDATE CONSTRAINT activity_ticket_shape;
CREATE INDEX activity_ticket_list ON activity ("hostId", "createdAt" DESC) WHERE "ticketGuestId" IS NOT NULL;

CREATE FUNCTION activity_ticket_mark_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."ticketGuestId" IS DISTINCT FROM OLD."ticketGuestId" THEN
    RAISE EXCEPTION 'activity_ticket_mark_immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER activity_ticket_mark_immutable BEFORE UPDATE ON activity
  FOR EACH ROW EXECUTE FUNCTION activity_ticket_mark_immutable();

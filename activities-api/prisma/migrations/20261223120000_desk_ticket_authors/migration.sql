-- specs/20261221-service-desk-portal T3 (AC-5.1; R-B1): a ticket a guest or an application opens has no author, and a file a
-- guest uploads has a guest uploader. declaredAtCreate marks a file declared by the request that opened the ticket.
ALTER TABLE activity ALTER COLUMN "authorUserId" DROP NOT NULL;
ALTER TABLE activity ADD CONSTRAINT activity_author_or_ticket CHECK (
  "authorUserId" IS NOT NULL OR "ticketGuestId" IS NOT NULL) NOT VALID;
ALTER TABLE activity VALIDATE CONSTRAINT activity_author_or_ticket;

ALTER TABLE activity_file ALTER COLUMN "uploadedByUserId" DROP NOT NULL;
ALTER TABLE activity_file ADD COLUMN "uploadedByGuestId" TEXT;
ALTER TABLE activity_file ADD COLUMN "declaredAtCreate" BOOLEAN NOT NULL DEFAULT false;   -- R-B1
ALTER TABLE activity_file ADD CONSTRAINT activity_file_uploader CHECK (
  ("uploadedByUserId" IS NULL) <> ("uploadedByGuestId" IS NULL)) NOT VALID;
ALTER TABLE activity_file VALIDATE CONSTRAINT activity_file_uploader;

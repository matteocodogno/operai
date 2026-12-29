-- specs/20261221-service-desk-portal (T29, US-10): a desk's own title, the name its guests see. Purely additive: no row is
-- rewritten and no title is made up for an existing desk, and the code before it does not notice the column.

-- AlterTable: NULL means the desk has no title of its own, and guests see the deployment's default (DESK_DEFAULT_TITLE).
ALTER TABLE "service_desk" ADD COLUMN "title" TEXT;

-- "No title" has one spelling, NULL, so the empty string is refused. char_length counts code points, as the title rule does
-- (src/desk/deskTitle.ts); which characters a title may hold is that rule's alone.
ALTER TABLE "service_desk" ADD CONSTRAINT "service_desk_title_length"
  CHECK ("title" IS NULL OR char_length("title") BETWEEN 1 AND 60);

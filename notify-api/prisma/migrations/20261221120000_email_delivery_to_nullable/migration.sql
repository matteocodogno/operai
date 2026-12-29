-- specs/20261221-service-desk-portal T2 (R-A2): a `keepAddress: false` template (the service desk guest emails) stores
-- no address. Additive: existing rows and every other template keep theirs.
ALTER TABLE email_delivery ALTER COLUMN "to" DROP NOT NULL;

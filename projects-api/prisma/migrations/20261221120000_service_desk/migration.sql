-- specs/20261221-service-desk (T5): the service desk of a project, the guests on its lists and the list entries.
-- Purely additive. A project is never deleted, so a desk never is: every foreign key is RESTRICT.

-- CreateTable
CREATE TABLE "service_desk" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "defaultAssigneeId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deactivatedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_desk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "desk_guest" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "erasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "desk_guest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_desk_entry" (
    "deskId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "name" TEXT,
    "addedById" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "service_desk_entry_pkey" PRIMARY KEY ("deskId","guestId")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_desk_projectId_key" ON "service_desk"("projectId");

-- CreateIndex
CREATE INDEX "service_desk_entry_guestId_idx" ON "service_desk_entry"("guestId");

-- AddForeignKey
ALTER TABLE "service_desk" ADD CONSTRAINT "service_desk_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_desk_entry" ADD CONSTRAINT "service_desk_entry_deskId_fkey" FOREIGN KEY ("deskId") REFERENCES "service_desk"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_desk_entry" ADD CONSTRAINT "service_desk_entry_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "desk_guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One address, one guest: unique on the normalised email, over the rows that still have one. An erased guest
-- (email NULL) is any number of rows.
CREATE UNIQUE INDEX "desk_guest_email_key" ON "desk_guest"("email") WHERE "email" IS NOT NULL;

-- A guest is erased exactly when its email is gone.
ALTER TABLE "desk_guest" ADD CONSTRAINT "desk_guest_erased_shape"
  CHECK (("email" IS NULL) = ("erasedAt" IS NOT NULL));

-- The stored address is the normalised one (trimmed, lower-cased), 3..254 characters.
ALTER TABLE "desk_guest" ADD CONSTRAINT "desk_guest_email_shape"
  CHECK ("email" IS NULL OR ("email" = lower(btrim("email")) AND length("email") BETWEEN 3 AND 254));

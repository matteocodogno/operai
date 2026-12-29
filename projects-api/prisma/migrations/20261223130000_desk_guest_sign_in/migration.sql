-- specs/20261221-service-desk-portal (T8): a guest's sign-in codes and sessions. Purely additive. Both go with their guest
-- (CASCADE), so an erasure can never leave a way in behind.

-- CreateTable
CREATE TABLE "guest_sign_in_code" (
    "id" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "codeHmac" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_sign_in_code_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guest_session" (
    "tokenHash" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guest_session_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX "guest_sign_in_code_guestId_createdAt_idx" ON "guest_sign_in_code"("guestId", "createdAt");

-- CreateIndex
CREATE INDEX "guest_session_guestId_idx" ON "guest_session"("guestId");

-- AddForeignKey
ALTER TABLE "guest_sign_in_code" ADD CONSTRAINT "guest_sign_in_code_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "desk_guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_session" ADD CONSTRAINT "guest_session_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "desk_guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- At most 5 wrong attempts are ever counted on a code (A22).
ALTER TABLE "guest_sign_in_code" ADD CONSTRAINT "guest_sign_in_code_attempts"
  CHECK ("failedAttempts" BETWEEN 0 AND 5);

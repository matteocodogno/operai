/**
 * The emailed code (specs/20261221-service-desk-portal T8; plan § API contracts, "Sign-in contracts", P2; spec A21, A22):
 * 8 digits, valid 10 minutes, once, until 5 wrong entries, ended by a newer one. Only an HMAC of it is stored.
 *
 * Nobody may learn from an answer whether an address is listed: the request for a code is answered the same whatever happened,
 * every refused entry is one refusal, and both take at least `RESPONSE_FLOOR_MS`. No address and no code is ever logged.
 */

import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { db } from "../../lib/db";
import { env } from "../../lib/env";
import { sendSignInCodeInBackground } from "../../lib/notifyEmail";
import { codeRequestSourceLimiter, codeSentGuestLimiter, codeSentTotalLimiter } from "../../lib/rateLimiter";
import { withoutGuestData } from "../../lib/withoutGuestData";
import { eligibleGuest } from "./desks";
import { portalNow } from "./runtime";
import { newSession } from "./session";

export const RESPONSE_FLOOR_MS = 400;
export const CODE_VALID_MINUTES = 10;
export const MAX_FAILED_ATTEMPTS = 5;
const TOTAL_KEY = "total";

/** Runs `work` and ends, however it ended, no sooner than the floor. */
export async function floored<T>(work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    // A timer may fire a millisecond early, so wait until the clock says so.
    for (let left = RESPONSE_FLOOR_MS - (performance.now() - start); left > 0; left = RESPONSE_FLOOR_MS - (performance.now() - start)) {
      await Bun.sleep(Math.ceil(left));
    }
  }
}

const codeHmac = (pepper: Buffer, guestId: string, code: string): Buffer =>
  createHmac("sha256", pepper).update(`${guestId}:${code}`).digest();

/** Uniform over the 100 000 000 codes (`randomInt` rejects the biased tail). */
const newCode = (): string => String(randomInt(100_000_000)).padStart(8, "0");

const limited = (scope: string): void => console.warn(`desk.sign_in_limited scope=${scope}`);

/** Ends the guest's earlier codes and stores a new one, one issue at a time per guest. */
async function issueCode(pepper: Buffer, guestId: string): Promise<{ id: string; code: string }> {
  const code = newCode();
  const createdAt = portalNow();
  const expiresAt = new Date(createdAt.getTime() + CODE_VALID_MINUTES * 60_000);
  const { id } = await withoutGuestData(() =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "desk_guest" WHERE "id" = ${guestId} FOR UPDATE`;
      await tx.guestSignInCode.deleteMany({ where: { guestId } });
      return tx.guestSignInCode.create({
        data: { guestId, codeHmac: codeHmac(pepper, guestId, code).toString("hex"), createdAt, expiresAt },
        select: { id: true },
      });
    }),
  );
  return { id, code };
}

/**
 * Sends a code to `email` if a guest of that address may sign in and the limits allow. Says nothing back. A request for an
 * address that gets no code spends none of the codes' limits (A21).
 */
export async function requestCode(pepper: Buffer, email: string, source: string): Promise<void> {
  if (!codeRequestSourceLimiter.consume(source).allowed) return limited("source");
  const guest = await eligibleGuest(email);
  if (!guest) return;
  // Both are looked at before either is spent, with no await between: a refusal by one costs nothing of the other.
  if (!codeSentGuestLimiter.peek(guest.id).allowed) return limited("guest");
  if (!codeSentTotalLimiter.peek(TOTAL_KEY).allowed) return limited("total");
  codeSentGuestLimiter.consume(guest.id);
  codeSentTotalLimiter.consume(TOTAL_KEY);
  try {
    const { id, code } = await issueCode(pepper, guest.id);
    // The default, whatever desks list the guest: the sign-in belongs to none of them (AC-10.9).
    sendSignInCodeInBackground({ to: email, code, codeId: id, validMinutes: CODE_VALID_MINUTES, title: env.DESK_DEFAULT_TITLE });
  } catch {
    // Only a listed address gets this far, so failing the request here would tell it apart.
    console.error("desk.sign_in_code_not_issued");
  }
}

/**
 * The session that `code` opens for `email`, or `null` for every reason there is to refuse. A wrong entry is counted by a
 * guarded update and the right one claimed by another, so a code works once and never after its 5th wrong entry.
 */
export async function enterCode(pepper: Buffer, email: string, code: string) {
  const guest = await eligibleGuest(email);
  if (!guest) return null;
  // The newest only: an older row is never a fallback for one that is used up, expired or out of attempts (A22).
  const newest = await withoutGuestData(() =>
    db.guestSignInCode.findFirst({ where: { guestId: guest.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
  );
  const now = portalNow();
  if (!newest || newest.usedAt !== null || newest.expiresAt <= now || newest.failedAttempts >= MAX_FAILED_ATTEMPTS) return null;

  const attemptsLeft = { id: newest.id, failedAttempts: { lt: MAX_FAILED_ATTEMPTS } };
  if (!timingSafeEqual(Buffer.from(newest.codeHmac, "hex"), codeHmac(pepper, guest.id, code))) {
    await withoutGuestData(() =>
      db.guestSignInCode.updateMany({ where: attemptsLeft, data: { failedAttempts: { increment: 1 } } }),
    );
    return null;
  }

  const session = newSession(guest.id);
  const claimed = await withoutGuestData(() =>
    db.$transaction(async (tx) => {
      const { count } = await tx.guestSignInCode.updateMany({
        where: { ...attemptsLeft, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (count !== 1) return false;
      await tx.guestSession.deleteMany({ where: { guestId: guest.id, expiresAt: { lte: now } } });
      await tx.guestSession.create({ data: session.row });
      return true;
    }),
  );
  return claimed ? { token: session.token, guestId: guest.id } : null;
}

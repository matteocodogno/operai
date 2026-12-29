/**
 * The portal's gate (specs/20261221-service-desk-portal T8; plan § API contracts, "Gate order"). Every portal route past the
 * sign-in takes `requireGuest`; every `{deskId}` route takes `requireDesk` after it. Both read the database on every request, so
 * a sign-out, a removal, a deactivation or an erasure holds from the next one. Every route that writes takes `guestWriteGate`,
 * which ends with one of the guest's places for a write (R-S1).
 */

import { createMiddleware } from "hono/factory";
import { db } from "../../lib/db";
import { problem, ProblemError } from "../../lib/problem";
import { takeGuestWritePlace } from "../../lib/rateLimiter";
import { withoutGuestData } from "../../lib/withoutGuestData";
import { guestDeskRows, type PortalDesk } from "./desks";
import { portalNow } from "./runtime";
import { sessionToken, tokenHash } from "./session";

export interface Guest {
  readonly id: string;
  readonly email: string;
}

const signInRequired = () => new ProblemError({ status: 401, code: "sign_in_required", detail: "Sign in to continue" });

/** Steps 1 and 2: a live session of a guest that is not erased. */
export const requireGuest = createMiddleware<{ Variables: { guest: Guest } }>(async (c, next) => {
  const token = sessionToken(c);
  if (!token) throw signInRequired();
  const session = await withoutGuestData(() =>
    db.guestSession.findUnique({
      where: { tokenHash: tokenHash(token) },
      select: { expiresAt: true, guest: { select: { id: true, email: true, erasedAt: true } } },
    }),
  );
  if (!session || session.expiresAt <= portalNow()) throw signInRequired();
  const { id, email, erasedAt } = session.guest;
  if (erasedAt !== null || email === null) throw signInRequired();
  c.set("guest", { id, email });
  await next();
});

/**
 * Step 6, the part projects-api knows: a closed or cancelled project takes no write (AC-5.10). The answer names neither: a
 * guest is not told which (base P10). An inactive desk is already a 404 by `requireDesk`.
 */
export const requireOpenProject = createMiddleware<{ Variables: { desk: PortalDesk } }>(async (c, next) => {
  if (!c.get("desk").acceptsTickets) {
    throw new ProblemError({ status: 409, code: "project_not_open", detail: "The project takes no changes" });
  }
  await next();
});

/** Step 4: the desk is one of the guest's. Somebody else's, a deactivated one and an unknown id are one answer. */
export const requireDesk = createMiddleware<{ Variables: { guest: Guest; desk: PortalDesk; projectId: string } }>(async (c, next) => {
  const deskId = c.req.param("deskId");
  const row = (await guestDeskRows(c.get("guest").id)).find(({ desk }) => desk.id === deskId);
  if (!row) throw new ProblemError({ status: 404, code: "desk_not_found", detail: "Desk not found" });
  c.set("desk", row.desk);
  c.set("projectId", row.projectId);
  await next();
});

/**
 * Step 7, its first part (R-S1): one of the guest's places for a write, held until the request ends, however it ends. It comes
 * after the steps projects-api answers by itself, so their refusals are unchanged, and before the hourly windows, so that
 * a refusal here spends none. The body has been read by then (`jsonOnly`): a request that never sends it holds no place.
 * A client that goes away does not free its place early: the write is still waiting on activities-api.
 */
const holdWritePlace = createMiddleware<{ Variables: { guest: Guest } }>(async (c, next) => {
  const giveBack = takeGuestWritePlace(c.get("guest").id);
  if (!giveBack) {
    console.warn("desk.write_limited scope=concurrent");
    const res = problem({ status: 429, code: "too_many_requests", detail: "Too many changes; wait and try again" }, c.req.path);
    res.headers.set("Retry-After", "1");
    return res;
  }
  try {
    await next();
  } finally {
    giveBack();
  }
  return undefined;
});

/**
 * The gate of every route that writes. `portal.limits.test.ts` fails on a write route that does not take it. Typed as a
 * mutable tuple: a route takes it as its `middleware` and reads from its members the variables each of them sets.
 */
export const guestWriteGate: [typeof requireGuest, typeof requireDesk, typeof requireOpenProject, typeof holdWritePlace] = [
  requireGuest,
  requireDesk,
  requireOpenProject,
  holdWritePlace,
];

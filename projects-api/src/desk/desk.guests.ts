/**
 * A service desk's list of guests: add and remove (specs/20261221-service-desk T8; AC-1.3, AC-1.10, AC-2.1, AC-2.2, AC-2.3, AC-2.7;
 * plan P10, P11, P12, R-N2, R-N3, R-D32, R-D33).
 *
 * Both routes are declared as the other desk writes are (`requireCapability` before the body, the entity check in the handler), so
 * the refusals come in the plan's order: 401, 503 `authz_unavailable`, 403 `forbidden`, 400, 404 `project_not_found`, 403
 * `out_of_scope`, 404 `desk_not_found`, 409 `project_not_open` (with `state`), and then the route's own: `desk_inactive`,
 * `domain_not_allowed`, `already_listed` for an add; `guest_not_listed` for a remove.
 *
 * Those checks first run on a read without a lock, so an ordinary refusal costs none. Each write then repeats the ones a concurrent
 * write could change, inside its transaction, in the lock order project row → desk row (P10, P12): the add re-checks the project
 * state, then `SELECT "active" … FOR UPDATE` on the desk row, then the current entry; the remove re-checks the project state and
 * updates only an entry that is current. The version bump is the transaction's last write and answers the version IT produced
 * (`UPDATE … RETURNING`, never a re-read, P11). A refused write bumps nothing: the bump comes after every refusal, in one
 * transaction.
 *
 * A removal writes only `removedAt` and the desk's version; it makes no outbound call, and the tickets the guest owns are
 * untouched (AC-2.7). A guest's address and name are personal data of a non-employee: nothing here puts either in a log line, an
 * error body or an example, and an unexpected failure is rethrown without the database's own text, which can quote a row
 * (ADR 20261221-a-guests-identity-lives-only-in-projects-api-…).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { PROJECT_MANAGE, assertCanManage, authorized, requireCapability } from "../auth/guards";
import type { AuthzVariables } from "../auth/authz.middleware";
import { db } from "../lib/db";
import { env } from "../lib/env";
import { IdParams, IdSchema, commonErrors, hasNoNul, isUniqueViolation } from "../lib/http";
import { isNulDatabaseError } from "../lib/nul";
import { ProblemError, conflict, unprocessable, validationHook } from "../lib/problem";
import type { Prisma } from "../lib/generated/prisma/client";
import { assertProjectOpen, lockProjectOpen } from "../projects/projectState";
import { isAllowedDomain } from "./allowedDomains";
import { deskHeaders, deskNotFound, projectNotFound } from "./answers";
import { GuestEntrySchema } from "./deskView";

const CHANGE = "changes to a desk's list";

// ─── Wire shapes ─────────────────────────────────────────────────────────────

/**
 * An address as it is stored: trimmed and lower-cased, printable ASCII (no space, one `@`, a dotted DNS-style domain), 3 to 254
 * characters. The ASCII rule keeps the stored form equal to what Postgres' `lower()` makes of it (the `desk_guest_email_shape`
 * CHECK), and an address that looks like a wellD one in another script is simply not a valid address here (plan § Security 1).
 * The messages never repeat the value.
 */
const EMAIL = /^[\x21-\x3f\x41-\x7e]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const EmailSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.string().min(3, "Enter an email address").max(254, "That email address is too long").regex(EMAIL, "Enter a valid email address"));

/** A name: trimmed, at most 120 characters, no control character; empty means none. */
const NameSchema = z
  .string()
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value), "The name must not contain control characters")
  .transform((value) => value.trim())
  .pipe(z.string().max(120, "The name is at most 120 characters"))
  .transform((value) => (value === "" ? null : value));

const AddGuestSchema = z.object({ email: EmailSchema, name: NameSchema.optional() }).strict();

const GuestAddedSchema = z.object({ entry: GuestEntrySchema, version: z.number().int() });
const GuestRemovedSchema = z.object({ version: z.number().int() });

const GuestParams = z.object({ id: IdSchema, guestId: IdSchema.refine(hasNoNul) });

// ─── Refusals ────────────────────────────────────────────────────────────────

const deskInactive = () => conflict("desk_inactive", "This desk is deactivated; reactivate it before adding to its list");
const alreadyListed = () => conflict("already_listed", "This address is already on the list");
const guestNotListed = () => new ProblemError({ status: 404, code: "guest_not_listed", detail: "This guest is not on the list" });
const domainNotAllowed = () =>
  unprocessable("People who sign in to Operai are not guests of a desk", {}, "domain_not_allowed");

/**
 * Lets the refusals through and turns anything else into an error that says only that a guest write failed, with the SQLSTATE or
 * Prisma code when there is one: the database's own message can quote the row it refused (an address, a name). A NUL refusal is
 * kept as it is: the global handler answers it from codes alone.
 */
async function withoutGuestData<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProblemError || isNulDatabaseError(error)) throw error;
    const code = typeof (error as { code?: unknown } | null)?.code === "string" ? ` (${(error as { code: string }).code})` : "";
    throw new Error(`A desk guest write failed${code}`);
  }
}

/** The guest of an address, if one exists (a lower-cased, trimmed address; erased guests hold none). */
const guestFor = (tx: Prisma.TransactionClient, email: string) => tx.deskGuest.findFirst({ where: { email }, select: { id: true } });

const json = (schema: z.ZodTypeAny) => ({ content: { "application/json": { schema } } });

const addGuestRoute = createRoute({
  method: "post",
  path: "/projects/{id}/desk/guests",
  tags: ["Service desk"],
  summary: "Add a guest to a desk's list (project:manage for the project's entity)",
  middleware: [...authorized, requireCapability(PROJECT_MANAGE)],
  request: {
    params: IdParams,
    body: { content: { "application/json": { schema: AddGuestSchema } }, required: true },
  },
  responses: {
    201: { description: "The entry and the desk's version after the add, also as ETag", ...json(GuestAddedSchema) },
    404: { description: "project_not_found, or desk_not_found" },
    409: { description: "project_not_open (closed / cancelled, with `state`), desk_inactive, or already_listed" },
    422: { description: "domain_not_allowed: the address is on a domain whose people sign in to Operai" },
    ...commonErrors,
  },
});

const removeGuestRoute = createRoute({
  method: "delete",
  path: "/projects/{id}/desk/guests/{guestId}",
  tags: ["Service desk"],
  summary:
    "Remove a guest from a desk's list (project:manage for the project's entity). Only the entry's `removedAt` is written: " +
    "the tickets the guest owns stay",
  middleware: [...authorized, requireCapability(PROJECT_MANAGE)],
  request: { params: GuestParams },
  responses: {
    200: { description: "The desk's version after the removal, also as ETag", ...json(GuestRemovedSchema) },
    404: { description: "project_not_found, desk_not_found, or guest_not_listed (no current entry on this desk)" },
    409: { description: "project_not_open (closed / cancelled, with `state`)" },
    ...commonErrors,
  },
});

export const deskGuestsRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

deskGuestsRouter.openapi(addGuestRoute, async (c) => {
  const { id } = c.req.valid("param");
  const { email, name } = c.req.valid("json");
  const project = await db.project.findUnique({
    where: { id },
    select: { entity: true, state: true, serviceDesk: { select: { id: true, active: true } } },
  });
  if (!project) throw projectNotFound();
  assertCanManage(c, project.entity);
  const desk = project.serviceDesk;
  if (!desk) throw deskNotFound();
  // The refusals, without a lock (the transaction repeats those a concurrent write can change). A closed project comes before an
  // inactive desk: the remedy `desk_inactive` implies, reactivating, is itself refused on such a project (R-D32).
  assertProjectOpen(project.state, CHANGE);
  if (!desk.active) throw deskInactive();
  if (isAllowedDomain(email, env.ALLOWED_SIGNUP_DOMAINS)) throw domainNotAllowed();
  if (await db.serviceDeskEntry.findFirst({ where: { deskId: desk.id, removedAt: null, guest: { email } }, select: { guestId: true } })) {
    throw alreadyListed();
  }

  const added = await withoutGuestData(() =>
    db.$transaction(async (tx) => {
      // Project row first, then the desk row (P10, P12): a close that committed meanwhile refuses the write.
      await lockProjectOpen(tx, id, CHANGE);
      const [locked] = await tx.$queryRaw<{ active: boolean }[]>`
        SELECT "active" FROM "service_desk" WHERE "id" = ${desk.id} FOR UPDATE`;
      if (!locked) throw deskNotFound();
      if (!locked.active) throw deskInactive();

      // The address is one guest across desks. Another desk adding it now is settled by the unique index, not by this read.
      let guest = await guestFor(tx, email);
      const entry = guest
        ? await tx.serviceDeskEntry.findUnique({ where: { deskId_guestId: { deskId: desk.id, guestId: guest.id } }, select: { removedAt: true } })
        : null;
      if (entry && entry.removedAt === null) throw alreadyListed();
      if (!guest) {
        await tx.deskGuest.createMany({ data: [{ email }], skipDuplicates: true });
        guest = await guestFor(tx, email);
        // Inserted just now, or by another desk's add that the unique index made this one wait for: a miss is a fault (500).
        if (!guest) throw new Error("no guest row after the insert");
      }

      const now = new Date();
      if (entry) {
        // A removed entry comes back in place: same guest id, current again, under the name given now.
        const reopened = await tx.serviceDeskEntry.updateMany({
          where: { deskId: desk.id, guestId: guest.id, removedAt: { not: null } },
          data: { name: name ?? null, addedById: c.get("userId"), addedAt: now, removedAt: null },
        });
        if (reopened.count !== 1) throw alreadyListed();
      } else {
        await tx.serviceDeskEntry
          .create({ data: { deskId: desk.id, guestId: guest.id, name: name ?? null, addedById: c.get("userId"), addedAt: now } })
          .catch((error: unknown) => {
            // The entry's primary key refused a second row for the pair.
            throw isUniqueViolation(error) ? alreadyListed() : error;
          });
      }
      // The version this write produced (one UPDATE … RETURNING), under the desk row's lock already held.
      const { version } = await tx.serviceDesk.update({ where: { id: desk.id }, data: { version: { increment: 1 } }, select: { version: true } });
      return { entry: { guestId: guest.id, email, name: name ?? null, addedAt: now.toISOString() }, version };
    }),
  );
  deskHeaders(c, added.version);
  return c.json(added, 201);
});

deskGuestsRouter.openapi(removeGuestRoute, async (c) => {
  const { id, guestId } = c.req.valid("param");
  const project = await db.project.findUnique({
    where: { id },
    select: { entity: true, state: true, serviceDesk: { select: { id: true } } },
  });
  if (!project) throw projectNotFound();
  assertCanManage(c, project.entity);
  const desk = project.serviceDesk;
  if (!desk) throw deskNotFound();
  // Before `guest_not_listed`: on a closed project the answer says nothing of who is on the list (R-D32).
  assertProjectOpen(project.state, CHANGE);
  if (!(await db.serviceDeskEntry.findFirst({ where: { deskId: desk.id, guestId, removedAt: null }, select: { guestId: true } }))) {
    throw guestNotListed();
  }

  const removed = await withoutGuestData(() =>
    db.$transaction(async (tx) => {
      await lockProjectOpen(tx, id, CHANGE);
      // Only a current entry is updated: when no row changes, a concurrent removal won, and nothing is bumped (P12).
      const changed = await tx.serviceDeskEntry.updateMany({
        where: { deskId: desk.id, guestId, removedAt: null },
        data: { removedAt: new Date() },
      });
      if (changed.count !== 1) throw guestNotListed();
      return tx.serviceDesk.update({ where: { id: desk.id }, data: { version: { increment: 1 } }, select: { version: true } });
    }),
  );
  deskHeaders(c, removed.version);
  return c.json({ version: removed.version }, 200);
});

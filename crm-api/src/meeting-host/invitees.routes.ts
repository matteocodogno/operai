/**
 * `POST /meeting-host/v1/invitees` (specs/20261126-meeting-scheduling T36; AC-2.2, AC-2.3, AC-2.6; plan.md § Host contract
 * additions, amendment PA-1): "which CRM contacts may this caller invite to a meeting hosted by this deal or company?".
 *
 * Authenticated with the CALLER's own JWT, forwarded by meetings-api, resolved live against `auth` like `resolve`
 * (src/meeting-host/resolve.routes.ts): contact emails go only to a person who can read the CRM (spec A6), so a caller
 * without `crm:access` is answered `closed` for an entity that exists and `missing` for one that does not, never a name or
 * an address. The route does NOT carry `requireCapability(crm:access)`: the answer is a 200 either way.
 *
 *   deal    -> the contacts of the deal's company;  company -> that company's contacts.
 *   ok      -> `organisation` is the company name; `contacts` are the company's non-archived contacts that HAVE an email,
 *              ordered by last name, first name, id, at most {@link MAX_INVITEES}.
 *
 * meetings-api COPIES the name and the email onto the meeting and keeps no contact link (D11), so the contact `id` is
 * only a stable key for the picker; nothing here reads or writes anything of meetings-api, and the request names no
 * invitee. An erased contact therefore leaves no meetings path to follow (AC-2.6).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { jwtMiddleware } from "../auth/jwt.middleware";
import { authzMiddleware, type AuthzVariables } from "../auth/authz.middleware";
import { CRM_ACCESS } from "../auth/guards";
import { hasCapability } from "../authz/conditions";
import { db } from "../lib/db";
import { commonErrors, idText } from "../lib/http";
import { validationHook } from "../lib/problem";

/** The most contacts one answer carries (plan § Host contract additions). */
export const MAX_INVITEES = 200;

const InviteesBody = z.object({ entityType: z.enum(["deal", "company"]), id: idText() }).strict();

const InviteesAnswer = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ok"),
    organisation: z.string(),
    contacts: z.array(z.object({ id: z.string(), name: z.string(), email: z.string() })).max(MAX_INVITEES),
  }),
  z.object({ state: z.literal("closed") }),
  z.object({ state: z.literal("missing") }),
]);

// Typed as a plain list for the same reason `authorized` is (guards.ts).
const hostCaller: MiddlewareHandler[] = [jwtMiddleware, authzMiddleware];

const inviteesRoute = createRoute({
  method: "post",
  path: "/meeting-host/v1/invitees",
  tags: ["Meeting host"],
  summary: "Which contacts of this deal's or company's organisation may the caller invite? (host contract v1)",
  // jwt + live authz, but NOT crm:access: a caller without it is answered `closed`.
  middleware: hostCaller,
  request: { body: { content: { "application/json": { schema: InviteesBody } }, required: true } },
  responses: {
    200: { description: "The organisation and its contacts with an email, or `closed` / `missing`", content: { "application/json": { schema: InviteesAnswer } } },
    ...commonErrors,
  },
});

export const meetingHostInviteesRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({
  defaultHook: validationHook,
});

meetingHostInviteesRouter.openapi(inviteesRoute, async (c) => {
  const { entityType, id } = c.req.valid("json");
  const { permissions } = c.get("authz");
  const mayRead = hasCapability(permissions, CRM_ACCESS[0], CRM_ACCESS[1]);

  // Existence first, and with no contact in the query, so a caller who cannot read learns nothing beyond the
  // accepted existence oracle of `resolve` (ids are unguessable cuids).
  let companyId: string | null;
  if (entityType === "company") {
    companyId = (await db.company.findUnique({ where: { id }, select: { id: true } }))?.id ?? null;
  } else {
    companyId = (await db.deal.findUnique({ where: { id }, select: { companyId: true } }))?.companyId ?? null;
  }
  if (companyId === null) return c.json({ state: "missing" as const }, 200);
  if (!mayRead) return c.json({ state: "closed" as const }, 200);

  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      name: true,
      contacts: {
        where: { archivedAt: null, AND: [{ email: { not: null } }, { email: { not: "" } }] },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
        take: MAX_INVITEES,
        select: { id: true, firstName: true, lastName: true, email: true },
      },
    },
  });
  if (!company) return c.json({ state: "missing" as const }, 200);

  const contacts = company.contacts.flatMap((contact) => {
    const email = contact.email?.trim();
    return email ? [{ id: contact.id, name: `${contact.firstName} ${contact.lastName}`.trim(), email }] : [];
  });
  return c.json({ state: "ok" as const, organisation: company.name, contacts }, 200);
});

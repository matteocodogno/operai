/**
 * The client's CRM contacts for the add form of a desk (specs/20261221-service-desk-portal T10; AC-2.10, AC-2.11, AC-2.12,
 * AC-2.13, AC-2.14; plan P15; ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-…, amended 2026-12-23).
 *
 *   GET /projects/:id/desk/contacts              the company's non-archived contacts: id, name, job title. Never an address
 *   GET /projects/:id/desk/contacts/:contactId   one of them: name and address
 *
 * The form is only FILLED from them: `POST …/desk/guests` receives an address and a name, knows nothing of a contact and makes
 * no CRM call, so no link between the two is kept and typing an address works with the CRM down.
 *
 * These are personal data of a client's people, shown to someone who may hold no `crm:access`. So:
 *   - only where a guest can be added: the gates of an add, in the same order: `forbidden`, `project_not_found`,
 *     `out_of_scope`, `desk_not_found`, `project_not_open`, `desk_inactive`;
 *   - the company is read from the project's row, never from the request;
 *   - every way of not finding a contact is ONE 404 `contact_not_found`;
 *   - read live, nothing stored or cached, `Cache-Control: no-store`;
 *   - no name, address or contact id in a log line or an error body (`withoutContactIds`).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { PROJECT_MANAGE, assertCanManage, authorized, requireCapability } from "../auth/guards";
import type { AuthzVariables } from "../auth/authz.middleware";
import { companyContacts, contactName, findCompanyContact, orCrmUnavailable } from "../lib/crm";
import { db } from "../lib/db";
import { IdParams, IdSchema, commonErrors } from "../lib/http";
import { ProblemError, conflict, validationHook } from "../lib/problem";
import { assertProjectOpen } from "../projects/projectState";
import { noStore } from "../purchase-orders/view";
import { deskNotFound, projectNotFound } from "./answers";

const CHANGE = "changes to a desk's list";
/** A desk entry's name is at most this long (`desk.guests.ts`). */
const MAX_NAME = 120;

// ─── Nothing of a contact's id in a log line or an error body ────────────────

/** Any path under a project's desk contacts; the second group is what follows, a contact's id. */
const CONTACTS_PATH = /^(\/projects\/[^/]+\/desk\/contacts)(\/[\s\S]*)?$/;

/**
 * Wraps the request logger: one contact's id is in its route's path, which both the logger's line and a problem's `instance`
 * would carry. For a path under the desk's contacts the line is written here, with `:contactId` in the id's place, and an error
 * answer says the same (so the four 404s are the same bytes). Every other request goes to `logged` unchanged.
 */
export const withoutContactIds =
  (logged: MiddlewareHandler): MiddlewareHandler =>
  async (c, next) => {
    const path = c.req.path;
    const match = CONTACTS_PATH.exec(path);
    if (!match) return logged(c, next);
    const written = match[2] ? `${match[1]}/:contactId` : path;
    const start = Date.now();
    await next();
    if (c.res.status >= 400 && written !== path) {
      const body = (await c.res.clone().json().catch(() => null)) as { instance?: string; detail?: string } | null;
      if (body) {
        if (body.instance !== undefined) body.instance = written;
        if (body.detail !== undefined) body.detail = body.detail.replaceAll(path, written);
        c.res = new Response(JSON.stringify(body), { status: c.res.status, headers: c.res.headers });
      }
    }
    console.log(`${c.req.method} ${written} ${c.res.status} ${Date.now() - start}ms`);
  };

// ─── Wire shapes and refusals ────────────────────────────────────────────────

const ContactListSchema = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string(), jobTitle: z.string().nullable() })),
  truncated: z.boolean(),
});
const ContactDetailSchema = z.object({ name: z.string(), email: z.string().nullable() });

/** Any text is taken for an id: one of the wrong shape is a contact that is not there, not a validation error. */
const ContactParams = z.object({ id: IdSchema, contactId: z.string() });

const deskInactive = () => conflict("desk_inactive", "This desk is deactivated; reactivate it before adding to its list");
const contactNotFound = () =>
  new ProblemError({ status: 404, code: "contact_not_found", detail: "This contact is not one of this client's contacts" });

/**
 * The CRM's name as an entry can take it: a control character, which the add refuses, becomes a space, and it is cut at 120
 * without splitting a character in two.
 */
function entryName(name: string): string {
  let fitted = "";
  for (const character of name.replace(/[\x00-\x1f\x7f]/g, " ")) {
    if (fitted.length + character.length > MAX_NAME) break;
    fitted += character;
  }
  return fitted.trim();
}

/**
 * The gates of an add, for the caller and this project, and then the project's company (`null` for a project without one,
 * which has no contacts). Read from the row: no request names a company.
 */
async function contactsCompany(c: Parameters<typeof assertCanManage>[0], projectId: string): Promise<string | null> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { entity: true, state: true, companyId: true, serviceDesk: { select: { active: true } } },
  });
  if (!project) throw projectNotFound();
  assertCanManage(c, project.entity);
  if (!project.serviceDesk) throw deskNotFound();
  assertProjectOpen(project.state, CHANGE);
  if (!project.serviceDesk.active) throw deskInactive();
  return project.companyId;
}

// ─── Routes ──────────────────────────────────────────────────────────────────

const json = (schema: z.ZodTypeAny) => ({ content: { "application/json": { schema } } });

const refusals = {
  409: { description: "project_not_open (closed / cancelled, with `state`), or desk_inactive" },
  ...commonErrors,
  503: { description: "crm_unavailable or authz_unavailable" },
} as const;

const listRoute = createRoute({
  method: "get",
  path: "/projects/{id}/desk/contacts",
  tags: ["Service desk"],
  summary: "The client's CRM contacts a guest can be picked from (project:manage for the project's entity)",
  description:
    "The non-archived contacts of the project's client company, read live, without any address. `Cache-Control: no-store`.",
  middleware: [...authorized, requireCapability(PROJECT_MANAGE)],
  request: { params: IdParams },
  responses: {
    200: { description: "The contacts; `truncated` when the CRM holds more", ...json(ContactListSchema) },
    404: { description: "project_not_found, or desk_not_found" },
    ...refusals,
  },
});

const contactRoute = createRoute({
  method: "get",
  path: "/projects/{id}/desk/contacts/{contactId}",
  tags: ["Service desk"],
  summary: "One of the client's CRM contacts, with their address (project:manage for the project's entity)",
  description: "`email` is `null` when the CRM holds no address. Read live, `Cache-Control: no-store`.",
  middleware: [...authorized, requireCapability(PROJECT_MANAGE)],
  request: { params: ContactParams },
  responses: {
    200: { description: "The name and address to fill the form with", ...json(ContactDetailSchema) },
    404: {
      description:
        "project_not_found, desk_not_found, or contact_not_found (one body for an unknown, archived, companyless or " +
        "other company's contact)",
    },
    ...refusals,
  },
});

export const deskContactsRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

deskContactsRouter.openapi(listRoute, async (c) => {
  const { id } = c.req.valid("param");
  const companyId = await contactsCompany(c, id);
  const { items, truncated } =
    companyId === null ? { items: [], truncated: false } : await orCrmUnavailable(companyContacts(companyId));
  noStore(c);
  return c.json({ items: items.map((item) => ({ ...item, name: entryName(item.name) })), truncated }, 200);
});

deskContactsRouter.openapi(contactRoute, async (c) => {
  const { id, contactId } = c.req.valid("param");
  const companyId = await contactsCompany(c, id);
  const contact = companyId === null ? null : await orCrmUnavailable(findCompanyContact(contactId, companyId));
  if (!contact) throw contactNotFound();
  noStore(c);
  return c.json({ name: entryName(contactName(contact)), email: contact.email?.trim() ? contact.email : null }, 200);
});

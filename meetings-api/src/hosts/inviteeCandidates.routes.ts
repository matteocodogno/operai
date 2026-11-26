/**
 * GET /hosts/{app}/{type}/{id}/invitee-candidates (T11) (specs/20261126-meeting-scheduling plan § API contracts;
 * AC-2.2, AC-2.3, A6). The people of the host entity's company that can be invited to a scheduled meeting,
 * asked of the host AS THE CALLER (`invitees`, at most one `via` hop to a registered host): a deal or a company answers
 * with its company's contacts, a project answers `via` its client company, and a caller who cannot read the CRM
 * gets `none`. The host is data: no branch on which one it is.
 *
 *   200 { state: "ok", organisation, contacts: [{ key, name, email }] }   only contacts that have an email
 *   200 { state: "none" }                                                  nothing to offer (no client company, a host
 *                                                                          without `invitees`, a caller who cannot read it)
 *   422 host_not_registered | host_entity_not_found                        missing and closed are the identical answer
 *   503 host_unavailable                                                   fail closed: an outage is never "none"
 *
 * `key` is only a stable list key for the form: picking a contact copies name, organisation and email into an external
 * participant and keeps no reference to the contact (D11, AC-2.6).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../auth/authz.middleware";
import { calendarUser } from "../calendar/featureSwitch";
import { commonErrors } from "../lib/http";
import { validationHook } from "../lib/problem";
import { callerOf } from "../meetings/caller";
import { invitees } from "./client";
import { hostEntityNotFound, hostUnavailable, requireHost } from "./reference";

const HostParams = z.object({
  app: z.string().min(1).max(64),
  type: z.string().min(1).max(64),
  id: z.string().min(1).max(64),
});

// The schedule validator's bounds (calendar/validate.ts): an offered contact must be one the form can submit as is.
const MAX_NAME = 100;
const MAX_ORGANISATION = 100;
const MAX_EMAIL = 254;
// Pragmatic and deliberately conservative: one `@`, no whitespace or control characters, a dotted domain.
const OFFERABLE_EMAIL = /^[^\s@\p{Cc}]{1,64}@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;

const clip = (text: string, max: number): string => {
  const chars = [...text.trim()];
  return chars.length > max ? chars.slice(0, max).join("") : chars.join("");
};

const Candidates = z.union([
  z.object({
    state: z.literal("ok"),
    organisation: z.string(),
    contacts: z.array(z.object({ key: z.string(), name: z.string(), email: z.string() })),
  }),
  z.object({ state: z.literal("none") }),
]);

const inviteeCandidates = createRoute({
  method: "get",
  path: "/hosts/{app}/{type}/{id}/invitee-candidates",
  tags: ["Hosts"],
  summary: "The people of the host entity's company that can be invited (meetings:access)",
  middleware: calendarUser,
  request: { params: HostParams },
  responses: {
    200: { description: "Contacts with an email, or none", content: { "application/json": { schema: Candidates } } },
    401: commonErrors[401],
    403: commonErrors[403],
    404: { description: "Calendar switched off" },
    422: { description: "host_not_registered, or host_entity_not_found (identical for missing and closed)" },
    503: { description: "host_unavailable, or auth is unavailable" },
  },
});

export const inviteeCandidatesRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

inviteeCandidatesRouter.openapi(inviteeCandidates, async (c) => {
  const { app, type, id } = c.req.valid("param");
  const definition = requireHost(app, type);
  const answer = await invitees(definition, callerOf(c).authorization, id);

  switch (answer.state) {
    case "unavailable":
      throw hostUnavailable();
    case "closed":
    case "missing":
      throw hostEntityNotFound();
    case "none":
      return c.json({ state: "none" as const }, 200);
    case "ok": {
      const seen = new Set<string>();
      const contacts: { key: string; name: string; email: string }[] = [];
      for (const contact of answer.contacts) {
        const email = (contact.email ?? "").trim();
        const name = clip(contact.name, MAX_NAME);
        if (name === "" || email.length > MAX_EMAIL || !OFFERABLE_EMAIL.test(email)) continue;
        // One person offered once, whatever their casing (the same address cannot be invited twice, AC-2.5).
        const address = email.toLowerCase();
        if (seen.has(address)) continue;
        seen.add(address);
        contacts.push({ key: contact.id, name, email });
      }
      return c.json({ state: "ok" as const, organisation: clip(answer.organisation, MAX_ORGANISATION), contacts }, 200);
    }
  }
});

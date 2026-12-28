/**
 * The activity-host contract (specs/20261110-activities T5; AC-3.2, AC-3.5, AC-3.8, AC-8.1, plan.md
 * § Host contract, ADR 20261110-activities-service-access-delegated-to-host). activities-api holds the tasks of a project but no permission
 * catalog: on every request it asks THIS service, with the caller's own JWT, who the caller is
 * to the project.
 *
 *   reader     the caller holds `projects:access` (every holder reads every project, D13)
 *   may.manage `project:manage` covering the project's entity (the rule of `assertCanManage`);
 *              `may.write` is the same grant
 *   writable   the project is not `closed` or `cancelled` (AC-3.8): the project stays readable
 *              and its tasks can be completed or reopened, nothing else is accepted
 *   assignees  who is on the project (`onProject`: the project manager, the listed members and the counted members of
 *              the attached teams, specs/20261126-teams AC-4.4): the only people a task may be given to (AC-3.1,
 *              AC-5.2). `null` when an attached team's members cannot be read: "could not find out", never the listed
 *              people alone (AC-5.4, D3, ADR 20261126-a-host-says-unknown-...). Only that one field is unknown: the
 *              batch and the rest of the item are answered. A project without a team never waits on auth.
 *   projectManagerId  the project manager alone, or null while a project from a deal awaits one: the fact hours-api uses to
 *              decide who sees a project's per-person hours (specs/20261112-project-hours AC-2.3, AC-2.7)
 *
 * Unlike every other route, a caller WITHOUT `projects:access` is not refused: the answer is
 * `reader:false` with every id `missing` (AC-7.4, AC-8.3 — a project one cannot read is
 * indistinguishable from one that does not exist). Only JWT and live authorization run; an `auth`
 * outage is the usual 503 `authz_unavailable`, which activities-api reads as `host_unavailable`. The route is inside
 * activities-api's 2 s, so it waits at most `HOST_AUTHZ_WAIT_MS` (500 ms) for a permission check it has not cached
 * (`hostAuthzMiddleware`, R13 a): late is the same 503, and the check, not aborted, fills the cache for the retry.
 * The route reads nothing it is not asked about and writes nothing. Its team read is the CACHED path (D2), never the
 * page's windows (D15, AC-5.6): a decision is not limited per person.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { PROJECTS_ACCESS, manageScope } from "../auth/guards";
import { hostAuthzMiddleware, type AuthzVariables } from "../auth/authz.middleware";
import { jwtMiddleware } from "../auth/jwt.middleware";
import { hasCapability } from "../authz/conditions";
import { db } from "../lib/db";
import { IdSchema } from "../lib/http";
import { validationHook } from "../lib/problem";
import { factsOrUnavailable, teamReader, type TeamFact } from "../lib/teams";
import { onProject } from "../projects/onProject";
import { guestAnswer } from "../desk/ownerLabel";

/** Hosts answer in batches of 25 (plan.md): activities-api splits larger sets. */
export const MAX_RESOLVE_IDS = 25;

/** The project states in which a task can no longer be created, edited, reassigned or deleted (AC-3.8). */
const READ_ONLY_STATES: readonly string[] = ["closed", "cancelled"];

const ResolveBodySchema = z
  .object({
    entityType: z.literal("project"),
    ids: z.array(IdSchema).max(MAX_RESOLVE_IDS),
    // The CRM's contacts and deals: accepted so a caller that sends it everywhere is not refused, never read, never answered.
    // Only `guest` is read: the guest ids to look for on the desks of the asked projects (specs/20261221-service-desk, R-N1).
    related: z.record(z.string(), z.array(IdSchema).max(100)).optional(),
  })
  .strict();

const ItemSchema = z.union([
  z.object({ id: z.string(), state: z.literal("missing") }),
  z.object({
    id: z.string(),
    state: z.literal("open"),
    writable: z.boolean(),
    label: z.string(),
    href: z.string(),
    may: z.object({ write: z.boolean(), manage: z.boolean() }),
    /** `null`: an attached team's members could not be read (D3). Never absent. */
    assignees: z.array(z.string()).nullable(),
    // The project's manager, stated as a fact, never as a rule: hours-api decides who may see a project's per-person hours
    // (specs/20261112-project-hours D-P2, AC-2.3). `null` while a project from a deal awaits one (D79, AC-2.7): the purchase
    // order's ops-manager is deliberately not named here.
    projectManagerId: z.string().nullable(),
  }),
]);

/**
 * A guest found on the desk of one asked project (R-N1: one id under two projects is two items, told apart by `parentId`). `href` is always
 * null: a guest has no page in Operai. An id with no entry on that project's desk is not answered at all.
 */
const RelatedGuestSchema = z.object({
  type: z.literal("guest"),
  id: z.string(),
  parentId: z.string(),
  label: z.string(),
  href: z.null(),
  guest: z.object({
    state: z.enum(["listed", "removed", "erased"]),
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
});

const ResolveResponseSchema = z.object({ reader: z.boolean(), items: z.array(ItemSchema), related: z.array(RelatedGuestSchema).optional() });

const resolveRoute = createRoute({
  method: "post",
  path: "/activity-host/v1/resolve",
  tags: ["Activity host"],
  summary: "What the caller may do with these projects' tasks (called by activities-api as the caller)",
  // JWT + live authorization only: a caller without projects:access gets `reader:false`, not a 403.
  middleware: [jwtMiddleware, hostAuthzMiddleware],
  request: { body: { content: { "application/json": { schema: ResolveBodySchema } }, required: true } },
  responses: {
    200: { description: "One item per distinct id, in request order", content: { "application/json": { schema: ResolveResponseSchema } } },
    401: { description: "Missing or invalid token" },
    400: { description: "Validation failed (validation_failed, as everywhere in this service)" },
    503: { description: "The authorization service is unavailable" },
  },
});

export const activityHostRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

activityHostRouter.openapi(resolveRoute, async (c) => {
  const { ids, related: relatedAsked } = c.req.valid("json");
  const distinct = [...new Set(ids)];
  const { permissions } = c.get("authz");
  // Derived from the caller's live permissions on every request; the answer is never cached.
  c.header("Cache-Control", "no-store");

  const reader = hasCapability(permissions, PROJECTS_ACCESS[0], PROJECTS_ACCESS[1]);
  if (!reader || distinct.length === 0) {
    return c.json({ reader, items: distinct.map((id) => ({ id, state: "missing" as const })) }, 200);
  }

  const rows = await db.project.findMany({
    where: { id: { in: distinct } },
    select: {
      id: true,
      name: true,
      entity: true,
      state: true,
      projectManagerId: true,
      members: { select: { userId: true }, orderBy: [{ addedAt: "asc" }, { userId: "asc" }] },
      attachedTeams: { select: { teamId: true }, orderBy: [{ attachedAt: "asc" }, { teamId: "asc" }] },
    },
  });
  // One cached read for every distinct team of the batch (never one per project); none when no project has a team.
  const teamIds = [...new Set(rows.flatMap((row) => row.attachedTeams.map((team) => team.teamId)))];
  const teamsRead = teamIds.length === 0 ? null : await teamReader.cached(teamIds);
  const assigneesOf = (row: (typeof rows)[number]): string[] | null => {
    const attachedTeamIds = row.attachedTeams.map((team) => team.teamId);
    const facts: ReadonlyMap<string, TeamFact> | "unavailable" =
      attachedTeamIds.length === 0 ? new Map() : teamsRead === null ? "unavailable" : factsOrUnavailable(teamsRead, attachedTeamIds);
    const people = onProject(
      { projectManagerId: row.projectManagerId, memberIds: row.members.map((member) => member.userId), attachedTeamIds },
      facts,
    );
    return people === "unavailable" ? null : people;
  };
  const byId = new Map(rows.map((row) => [row.id, row]));
  const scope = manageScope(c);

  const items = distinct.map((id) => {
    const row = byId.get(id);
    if (!row) return { id, state: "missing" as const };
    const manage = scope.includes(row.entity);
    return {
      id,
      state: "open" as const,
      writable: !READ_ONLY_STATES.includes(row.state),
      label: row.name,
      href: `/projects/${row.id}`,
      may: { write: manage, manage },
      // A project from a deal has no project manager until its ops-manager picks one (specs/20261103-projects-handoff D42):
      // then only the team can be given a task. `null` when a team's members are unknown (D3), never the listed set alone.
      assignees: assigneesOf(row),
      projectManagerId: row.projectManagerId,
    };
  });

  // The guests asked about, on the desk of each asked project that exists: one query, keyed by (project, guest) so a guest of another
  // project's desk is never answered here. An id with no entry on that project's desk gets no item (R-N1). Nothing here is logged.
  const guestIds = [...new Set(relatedAsked?.["guest"] ?? [])];
  const entries =
    guestIds.length === 0 || rows.length === 0
      ? []
      : await db.serviceDeskEntry.findMany({
          where: { guestId: { in: guestIds }, desk: { projectId: { in: rows.map((row) => row.id) } } },
          select: {
            guestId: true,
            name: true,
            removedAt: true,
            desk: { select: { projectId: true, active: true } },
            guest: { select: { email: true, erasedAt: true } },
          },
          orderBy: [{ desk: { projectId: "asc" } }, { guestId: "asc" }],
        });
  const related = entries.map((entry) => {
    const { label, guest } = guestAnswer({
      name: entry.name,
      email: entry.guest.email,
      erased: entry.guest.erasedAt !== null || entry.guest.email === null,
      removed: entry.removedAt !== null,
      deskActive: entry.desk.active,
    });
    return { type: "guest" as const, id: entry.guestId, parentId: entry.desk.projectId, label, href: null, guest };
  });
  return c.json({ reader, items, related }, 200);
});

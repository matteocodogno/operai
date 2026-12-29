/**
 * The desk as the manager routes answer it (specs/20261221-service-desk plan § API contracts `DeskView`; AC-1.1, AC-1.6).
 *
 * `title` is the desk's own, `null` when it has none; `defaultTitle` is the deployment's, what its guests see while `title`
 * is `null` (specs/20261221-service-desk-portal US-10, AC-10.2). The default is read for each answer and never stored.
 *
 * `defaultAssignee.onProject` is `true`, `false`, or `null` when an attached team's members could not be read: unknown is not
 * nobody (specs/20261126-teams D3), so the card says "no longer on the project" of `false` only. The guests are the CURRENT entries (not removed, not
 * erased), by label. An address is personal data of a non-employee: it is in this answer for `projects:access` holders (the
 * task view's own audience) and in no log line, error body or example (ADR 20261221-a-guests-identity-lives-only-in-projects-api-…).
 */

import { z } from "@hono/zod-openapi";
import { env } from "../lib/env";
import { teamReader } from "../lib/teams";
import type { Person } from "../lib/people";
import { onProjectKnown } from "../projects/onProject";
import type { Prisma } from "../lib/generated/prisma/client";

/** What the rule of who is on a project reads of a project row (no `members` or teams are loaded for anything else). */
export const onProjectSelect = {
  projectManagerId: true,
  members: { select: { userId: true }, orderBy: [{ addedAt: "asc" }, { userId: "asc" }] },
  attachedTeams: { select: { teamId: true }, orderBy: [{ attachedAt: "asc" }, { teamId: "asc" }] },
} satisfies Prisma.ProjectSelect;

export type OnProjectFacts = Prisma.ProjectGetPayload<{ select: typeof onProjectSelect }>;

/** The desk row with its current entries, as the view reads it. */
export const deskInclude = {
  entries: { where: { removedAt: null }, include: { guest: { select: { email: true } } } },
} satisfies Prisma.ServiceDeskInclude;

export type DeskRow = Prisma.ServiceDeskGetPayload<{ include: typeof deskInclude }>;

const teamIdsOf = (project: OnProjectFacts): string[] => project.attachedTeams.map((team) => team.teamId);

/** `true`/`false` when the project's rows and `teams` settle whether `userId` is on it, `null` when a team is not known. */
function standingGiven(project: OnProjectFacts, userId: string, teams: Parameters<typeof onProjectKnown>[1]): boolean | null {
  const known = onProjectKnown(
    {
      projectManagerId: project.projectManagerId,
      memberIds: project.members.map((m) => m.userId),
      attachedTeamIds: teamIdsOf(project),
    },
    teams,
  );
  if (known.ids.includes(userId)) return true;
  return known.complete ? false : null;
}

/**
 * Whether `userId` is on the project: `true`/`false` when that is known, `null` when an attached team's members could not be
 * read and the person is not among those known (the teams plan's D3). Reads teams by the decisions' cached path (D2), once, and
 * not at all for a project without an attached team. A decision (activation, a change of default assignee) refuses on `null`.
 */
export async function standingOnProject(project: OnProjectFacts, userId: string): Promise<boolean | null> {
  const attachedTeamIds = teamIdsOf(project);
  const read = attachedTeamIds.length === 0 ? null : await teamReader.cached(attachedTeamIds);
  return standingGiven(project, userId, read === null ? new Map() : read.teams);
}

/**
 * The same, from the project's own rows alone: no team is read, so on a project with an attached team anyone but the manager
 * and the listed members is `null`. For a deactivation, which makes no outbound call for the desk (AC-1.8).
 */
export const standingWithoutTeams = (project: OnProjectFacts, userId: string): boolean | null =>
  standingGiven(project, userId, new Map());

export const GuestEntrySchema = z.object({
  guestId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  addedAt: z.string(),
});

export const DeskViewSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  active: z.boolean(),
  activatedAt: z.string(),
  deactivatedAt: z.string().nullable(),
  title: z.string().nullable(),
  defaultTitle: z.string(),
  defaultAssignee: z.object({
    id: z.string(),
    name: z.string().nullable(),
    onProject: z.boolean().nullable(),
  }),
  guests: z.array(GuestEntrySchema),
  version: z.number().int(),
  may: z.object({ manage: z.boolean() }),
});

export type DeskView = z.infer<typeof DeskViewSchema>;

const label = (entry: { name: string | null; email: string }): string => (entry.name ?? entry.email).toLocaleLowerCase("en");

/** The current entries of a desk, by label (name, else address) and then address, so the order is stable. */
function guestsOf(row: DeskRow): DeskView["guests"] {
  return row.entries
    .filter((entry): entry is typeof entry & { guest: { email: string } } => entry.guest.email !== null)
    .map((entry) => ({ guestId: entry.guestId, email: entry.guest.email, name: entry.name, addedAt: entry.addedAt.toISOString() }))
    .sort((a, b) => label(a).localeCompare(label(b), "en") || a.email.localeCompare(b.email, "en"));
}

export function toDeskView(
  row: DeskRow,
  facts: { readonly assignee: Person; readonly onProject: boolean | null; readonly canManage: boolean },
): DeskView {
  return {
    id: row.id,
    projectId: row.projectId,
    active: row.active,
    activatedAt: row.activatedAt.toISOString(),
    deactivatedAt: row.deactivatedAt?.toISOString() ?? null,
    title: row.title,
    defaultTitle: env.DESK_DEFAULT_TITLE,
    defaultAssignee: { id: row.defaultAssigneeId, name: facts.assignee.name, onProject: facts.onProject },
    guests: guestsOf(row),
    version: row.version,
    may: { manage: facts.canManage },
  };
}

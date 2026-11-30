/**
 * The totals of a set of entries (specs/20261112-time-tracking T18; plan § Totals, § Views, ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route amendment A1; AC-1.4, AC-2.6, AC-4.4,
 * AC-4.5, AC-4.7, AC-4.8, AC-4.10).
 *
 * `totalsOf` takes the database's question (`where`, built by src/entries/filters.ts `entryWhere` from the request),
 * groups the matching entries in SQL, then names the groups through the labels layer (src/labels/) asking ONLY the
 * sources the grouping needs. Whose entries `where` selects is not decided here: the route builds it from the scope
 * the oversight check hands out (src/oversight/scope.ts: the caller's own, one person's, or everyone's), so the same
 * aggregation serves all three.
 */

import { db } from "../lib/db";
import type { Prisma } from "../lib/generated/prisma/client";
import { resolveLabels, type LabelNeeds, type Labels } from "../labels/resolve";
import type { EntityLabel, MeetingLink } from "../labels/types";
import { Tally, byKeyDesc, byLabel, byMinutesThenLabel, type Grouping, type TotalsAnswer } from "./groups";

const dayText = (day: Date): string => day.toISOString().slice(0, 10);

const sumOf = (row: { readonly _sum: { readonly minutes: number | null } }): number => row._sum.minutes ?? 0;

/** One group per day with entries, or per calendar month: both read nothing but this service's own table. */
async function byDay(where: Prisma.TimeEntryWhereInput, key: (day: string) => string): Promise<TotalsAnswer> {
  const rows = await db.timeEntry.groupBy({ by: ["day"], where, _sum: { minutes: true } });
  const tally = new Tally();
  for (const row of rows) tally.addKeyed({ key: key(dayText(row.day)), label: null }, sumOf(row));
  return { totalMinutes: tally.totalMinutes, groups: tally.groups(byKeyDesc, []), unavailable: [] };
}

/**
 * One group per person with entries, named as `auth` names them NOW (AC-4.8; nothing about a name is stored). A person
 * `auth` cannot name stays counted with `label: null` and `status: "unknown"`, and `identities` is named (AC-4.7).
 */
async function byPerson(where: Prisma.TimeEntryWhereInput, authorization: string): Promise<TotalsAnswer> {
  const rows = await db.timeEntry.groupBy({ by: ["userId"], where, _sum: { minutes: true } });
  const labels = await resolveLabels(authorization, { userIds: rows.map((row) => row.userId) });
  const tally = new Tally();
  for (const row of rows) {
    const person = labels.person(row.userId);
    tally.addKeyed({ key: row.userId, label: person.name, status: person.status }, sumOf(row));
  }
  return { totalMinutes: tally.totalMinutes, groups: tally.groups(byLabel, []), unavailable: labels.unavailable };
}

/**
 * Counts `minutes` under the entity `id` when the viewer may read it (its own group, named as they read it), else in
 * the ONE merged group that says why they cannot: `hidden` (may not read it) or `unavailable` (its owner did not
 * answer). A group per unreadable id would be a column of identical rows (plan § Totals, "What the viewer cannot name").
 */
function placeEntity(tally: Tally, label: EntityLabel, id: string, minutes: number): void {
  if (label.visibility === "visible") tally.addKeyed({ key: id, label: label.label }, minutes);
  else tally.addBucket(label.visibility, minutes);
}

/** What `byRecord` needs to know of the kind of record it groups by: a project or a deal. */
interface RecordGrouping {
  /** The entry's own column for the record. */
  readonly column: "projectId" | "dealId";
  /** What to ask the labels layer: the records the entries are on, and the meetings whose CURRENT record is wanted (never their titles). */
  readonly needs: (recordIds: string[], meetingIds: string[]) => LabelNeeds;
  /** A record an entry is on, as the viewer reads it. */
  readonly record: (labels: Labels, id: string) => EntityLabel;
  /** The record a meeting's hours count for, as the viewer reads it. */
  readonly link: (labels: Labels, meetingId: string) => MeetingLink;
  /** The group of a meeting whose current record could not be read. */
  readonly unknown: "project-unknown" | "deal-unknown";
}

/**
 * By project (specs/20261112-project-hours AC-4.1, AC-4.5, D78): projects-api names the projects as the viewer. A meeting whose current project
 * could not be read (`meeting-projects` did not answer) is `project-unknown`. `none` is what is on no project: a deal or no-entity entry, a
 * meeting linked to no project (to a deal, to another host, to nothing), or one meetings-api no longer holds.
 */
const BY_PROJECT: RecordGrouping = {
  column: "projectId",
  needs: (projectIds, meetingProjectIds) => ({ projectIds, meetingProjectIds }),
  record: (labels, id) => labels.project(id),
  link: (labels, meetingId) => labels.meetingProject(meetingId),
  unknown: "project-unknown",
};

/**
 * By deal (AC-2.6): crm-api names the deals as the viewer. A meeting whose current deal could not be read (`meeting-deals` did not answer) is
 * `deal-unknown`. `none` is what has no deal: a project or no-entity entry, a meeting linked to no deal or to a host that is not a CRM deal, or
 * one meetings-api no longer holds.
 */
const BY_DEAL: RecordGrouping = {
  column: "dealId",
  needs: (dealIds, meetingDealIds) => ({ dealIds, meetingDealIds }),
  record: (labels, id) => labels.deal(id),
  link: (labels, meetingId) => labels.meetingDeal(meetingId),
  unknown: "deal-unknown",
};

/**
 * One group per project or deal the viewer can read (`grouping`): the entries on the record PLUS the entries on the meetings linked to it NOW
 * (AC-2.6; specs/20261112-project-hours AC-4.1, AC-4.5, D78), so a relinked meeting's hours move with it (nothing about the record is stored on an
 * entry). A record and a meeting's record pass through the same read of the viewer's access (AC-4.10, ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route A1): the
 * link is read with hours-api's own credential, so it is named only to a viewer who may read the record it names — never by id or by name
 * otherwise — and what they may not read is ONE `hidden` group, what its owner did not answer ONE `unavailable` group.
 *
 * A meeting whose current record could not be read is `grouping.unknown`, and stays counted: a total never loses entries (AC-4.7).
 */
async function byRecord(where: Prisma.TimeEntryWhereInput, authorization: string, grouping: RecordGrouping): Promise<TotalsAnswer> {
  const grouped = await db.timeEntry.groupBy({ by: [grouping.column, "meetingId"], where, _sum: { minutes: true } });
  const rows = grouped.map((row) => ({ recordId: row[grouping.column], meetingId: row.meetingId, minutes: sumOf(row) }));
  // The title of a meeting is not needed, only its record: `meetingProjectIds` / `meetingDealIds`, never `meetingIds`.
  const labels = await resolveLabels(
    authorization,
    grouping.needs(
      rows.flatMap((row) => (row.recordId === null ? [] : [row.recordId])),
      rows.flatMap((row) => (row.meetingId === null ? [] : [row.meetingId])),
    ),
  );
  const tally = new Tally();
  for (const { recordId, meetingId, minutes } of rows) {
    if (recordId !== null) {
      placeEntity(tally, grouping.record(labels, recordId), recordId, minutes);
    } else if (meetingId !== null) {
      const link = grouping.link(labels, meetingId);
      switch (link.state) {
        case "linked":
          if (link.visibility === "visible") tally.addKeyed({ key: link.id, label: link.label }, minutes);
          else tally.addBucket(link.visibility, minutes);
          break;
        case "unknown":
          tally.addBucket(grouping.unknown, minutes);
          break;
        case "none":
          tally.addBucket("none", minutes);
          break;
      }
    } else {
      tally.addBucket("none", minutes);
    }
  }
  return {
    totalMinutes: tally.totalMinutes,
    groups: tally.groups(byMinutesThenLabel, ["hidden", "unavailable", grouping.unknown, "none"]),
    unavailable: labels.unavailable,
  };
}

/**
 * One group per category used (the entries on no entity); every entry on a project, a deal or a meeting is `none`.
 * The name is the list's own, as typed (AC-3.8), and it is shown even when the category is retired (AC-3.4).
 * Categories are this service's table, so no other service is asked.
 */
async function byCategory(where: Prisma.TimeEntryWhereInput): Promise<TotalsAnswer> {
  const rows = await db.timeEntry.groupBy({ by: ["categoryId"], where, _sum: { minutes: true } });
  const ids = rows.flatMap((row) => (row.categoryId === null ? [] : [row.categoryId]));
  const categories = new Map((await db.timeCategory.findMany({ where: { id: { in: ids } } })).map((category) => [category.id, category]));
  const tally = new Tally();
  for (const row of rows) {
    if (row.categoryId === null) {
      tally.addBucket("none", sumOf(row));
      continue;
    }
    // The foreign key forbids a category that is gone, so a missing one is corruption, not a case.
    const category = categories.get(row.categoryId);
    if (category === undefined) throw new Error(`entries are on category ${row.categoryId}, which does not exist`);
    tally.addKeyed({ key: category.id, label: category.name, retired: category.retiredAt !== null }, sumOf(row));
  }
  return { totalMinutes: tally.totalMinutes, groups: tally.groups(byMinutesThenLabel, ["none"]), unavailable: [] };
}

/**
 * The entries `where` selects, grouped by `groupBy`.
 * `authorization` is the viewer's own `Authorization` header value: every name is read as the viewer (plan § Views).
 */
export async function totalsOf(groupBy: Grouping, where: Prisma.TimeEntryWhereInput, authorization: string): Promise<TotalsAnswer> {
  switch (groupBy) {
    case "person":
      return byPerson(where, authorization);
    case "project":
      return byRecord(where, authorization, BY_PROJECT);
    case "deal":
      return byRecord(where, authorization, BY_DEAL);
    case "day":
      return byDay(where, (day) => day);
    case "month":
      return byDay(where, (day) => day.slice(0, 7));
    case "category":
      return byCategory(where);
  }
}

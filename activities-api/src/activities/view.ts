/**
 * The activity view (specs/20261110-activities plan § API contracts): crm-api's `ActivityView` unchanged, plus
 * `kind`, `project {id, name}|null` and `may {edit, delete, complete}` computed per caller from
 * the host's answer and the registry rules (design G4: the UI never guesses). No hrefs: the
 * UIs build `/crm/...` and `/projects/...` links from ids (design G8). Labels (company, contact,
 * deal, project) come from the host's resolve answer; one the host no longer returns renders
 * `name: null` (`title: null` for a deal).
 */

import { z } from "@hono/zod-openapi";
import type { Prisma } from "../lib/generated/prisma/client";
import { PersonRefSchema, toDateOnly, type HeaderSource } from "../lib/http";
import { loadPeople } from "../lib/people";
import type { HostRelated, RelatedType } from "../hosts/registry";
import type { HostSession, OpenEntity } from "./access";
import { mayFlags, mayReadDetails } from "./rules";
import { FileSchema, storedFiles, toFileView } from "../files/files";

export const ACTIVITY_TYPES = ["note", "call", "meeting", "email", "task"] as const;
export const ACTIVITY_KINDS = ["pre_sales", "operational"] as const;
/** US-9: who sees an activity's details. */
export const DETAILS_VISIBILITIES = ["everyone", "sales_team", "author"] as const;

const MayFlagsSchema = z.object({ edit: z.boolean(), delete: z.boolean(), complete: z.boolean() });

export const ScheduledMeetingSchema = z.object({ meetingId: z.string(), plannedStart: z.string(), cancelled: z.boolean() });

/** Who owns a ticket (specs/20261221-service-desk AC-6.3): the guest's id, the host's word on the guest and, in the `full` mode only, what the desk shows of them. */
export const TICKET_OWNER_STATES = ["listed", "removed", "erased", "unknown"] as const;
export const TicketSchema = z.object({
  owner: z.object({
    guestId: z.string(),
    /** `unknown`: the host did not answer for this guest (it never says nobody). */
    state: z.enum(TICKET_OWNER_STATES),
    /** Personal data of a non-employee. Null on `GET /activities?ids=` (R-D34), when erased, and when the host did not say. */
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
});

export const ActivitySchema = z.object({
  id: z.string(),
  kind: z.enum(ACTIVITY_KINDS),
  type: z.enum(ACTIVITY_TYPES),
  subject: z.string(),
  /** Null for a meeting activity: its content is the meeting, reached through `meeting` (specs/20261104-meetings AC-14.2). */
  body: z.string().nullable(),
  occurredAt: z.string(),
  /** The CRM company (a pre-sales activity), else null. */
  company: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  /** The project (an operational task), else null. */
  project: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  contact: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  deal: z.object({ id: z.string(), title: z.string().nullable() }).nullable(),
  /** Null on a ticket a guest or an application opened (specs/20261221-service-desk-portal): no colleague wrote it. */
  author: PersonRefSchema.nullable(),
  /** The wellD colleagues who took part, besides the author and the assignee (US-8, specs/20261110-activities US-5). */
  participants: z.array(PersonRefSchema),
  /** The Meetings meeting this activity mirrors (specs/20261104-meetings US-14), or null. */
  meeting: z.object({ id: z.string(), href: z.string(), scheduled: z.boolean(), cancelled: z.boolean() }).nullable(),
  /**
   * The meetings planned from this task (specs/20261126-meeting-scheduling AC-6.6, AC-6.7), by planned start; always `[]` on anything but a task.
   * NO title and no link, whoever reads: the title comes from meetings-api, only to those who can open the meeting (A1).
   */
  scheduledMeetings: z.array(ScheduledMeetingSchema),
  task: z
    .object({
      dueDate: z.string().nullable(),
      assignee: PersonRefSchema.nullable(),
      /** US-10: done when completed, in progress when started and not done, open otherwise. */
      status: z.enum(["open", "in_progress", "done"]),
      startedAt: z.string().nullable(),
      startedBy: PersonRefSchema.nullable(),
      completedAt: z.string().nullable(),
      completedBy: PersonRefSchema.nullable(),
      /** The tasks it waits on (US-6); `blocked` while any of them is open. */
      blockedBy: z.array(z.object({ id: z.string(), subject: z.string(), completed: z.boolean() })),
      blocked: z.boolean(),
      /** The task's rich description (ADR 20261113-task-description-files-in-activities-api-bucket): a TipTap document, or null. */
      description: z.record(z.string(), z.unknown()).nullable(),
      /** Its stored images and attachments, oldest first. */
      files: z.array(FileSchema),
    })
    .nullable(),
  /** A ticket's owner (AC-6.1, AC-6.3), or null for anything that is not a ticket (a CRM activity never is). */
  ticket: TicketSchema.nullable(),
  may: MayFlagsSchema,
  /** US-9: who sees the details (text, a task's description and files); always `everyone` on a project task. */
  detailsVisibility: z.enum(DETAILS_VISIBILITIES),
  /** US-9: true when this caller may not see them: `body` and `task.description` are then null and `task.files` empty. */
  detailsHidden: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const withRefs = {
  blockedBy: {
    select: { blocker: { select: { id: true, subject: true, completedAt: true } } },
    orderBy: { createdAt: "asc" },
  },
  // Insertion order (the rows of one write are staggered by `staggered`); the user id breaks any remaining tie.
  participants: { select: { userId: true }, orderBy: [{ createdAt: "asc" }, { userId: "asc" }] },
  files: storedFiles,
  // Planned order; the id breaks a tie so two meetings at one instant keep a stable order (AC-6.7).
  scheduledMeetings: {
    select: { meetingId: true, plannedStart: true, cancelled: true },
    orderBy: [{ plannedStart: "asc" }, { meetingId: "asc" }],
  },
} satisfies Prisma.ActivityInclude;
export type ActivityRow = Prisma.ActivityGetPayload<{ include: typeof withRefs }>;

type Caller = HeaderSource & { get(key: "userId"): string };

/** The related contact/deal ids a set of rows refers to, per company, as the resolve call wants them. */
export function relatedIdsOf(rows: readonly (Pick<ActivityRow, "contactId" | "dealId"> & Partial<Pick<ActivityRow, "ticketGuestId">>)[]): Record<RelatedType, string[]> {
  return {
    contact: rows.flatMap((row) => (row.contactId ? [row.contactId] : [])),
    deal: rows.flatMap((row) => (row.dealId ? [row.dealId] : [])),
    guest: rows.flatMap((row) => (row.ticketGuestId ? [row.ticketGuestId] : [])),
  };
}

/** Asks each host once for the entities (and contacts/deals) the rows hang on. */
export async function loadHostsFor(session: HostSession, rows: readonly ActivityRow[]): Promise<void> {
  for (const host of session.registry.all()) {
    const mine = rows.filter((row) => row.hostApp === host.app && row.hostType === host.entityType);
    if (mine.length === 0) continue;
    await session.load(
      host,
      mine.map((row) => row.hostId),
      relatedIdsOf(mine),
    );
  }
}

const labelOf = (entity: ReturnType<HostSession["entity"]>): string | null => (entity?.state === "open" ? entity.label : null);

/**
 * How much of a ticket owner the view shows (R-D34). `full`: the name and email the host sent (the board, the drawer, a write's
 * answer: a browser reads them). `id_and_state`: the guest id and the host's state only; `name` and `email` are written as `null`
 * literals and never read from the host's answer. The lookup by id, which other services call as the person, uses the second.
 */
export type TicketOwnerMode = "full" | "id_and_state";

function ticketOf(guestId: string, item: HostRelated | undefined, mode: TicketOwnerMode): z.infer<typeof TicketSchema> {
  const known = item?.type === "guest" ? item.guest : undefined;
  if (mode === "id_and_state") return { owner: { guestId, state: known?.state ?? "unknown", name: null, email: null } };
  return { owner: { guestId, state: known?.state ?? "unknown", name: known?.name ?? null, email: known?.email ?? null } };
}

export async function toViews(
  c: Caller,
  rows: readonly ActivityRow[],
  session: HostSession,
  options: { readonly ticketOwner?: TicketOwnerMode } = {},
) {
  const ticketOwner = options.ticketOwner ?? "full";
  await loadHostsFor(session, rows);
  const userId = c.get("userId");
  const { person, maybe } = await loadPeople(
    c,
    rows.flatMap((row) => [
      row.authorUserId,
      row.assigneeUserId,
      row.completedByUserId,
      row.startedByUserId,
      ...row.participants.map((participant) => participant.userId),
      ...row.files.map((file) => file.uploadedByUserId),
    ]),
  );
  return rows.map((row) => {
    const host = session.registry.get(row.hostApp, row.hostType);
    // The init migration's CHECK allows only the two registered hosts: anything else is a fault, not a 404.
    if (!host) throw new Error(`activity ${row.id} belongs to an unregistered host ${row.hostApp}/${row.hostType}`);
    const entity = session.entity(host, row.hostId);
    const open: OpenEntity | undefined = entity?.state === "open" ? entity : undefined;
    const ref = { id: row.hostId, name: labelOf(entity) };
    const contact = row.contactId ? session.relatedOf("contact", row.contactId, row.hostId) : undefined;
    const deal = row.dealId ? session.relatedOf("deal", row.dealId, row.hostId) : undefined;
    const guest = row.ticketGuestId ? session.relatedOf("guest", row.ticketGuestId, row.hostId) : undefined;
    // US-9: the details are not sent at all to a caller who may not see them (AC-9.2).
    const hidden = !mayReadDetails(row, userId, session.inSalesTeam(host));
    return {
      id: row.id,
      kind: row.kind,
      type: row.type,
      subject: row.subject,
      // AC-14.2: a meeting activity's body is the link and nothing else, whatever the row holds.
      body: row.meetingId === null && !hidden ? row.body : null,
      occurredAt: row.occurredAt.toISOString(),
      company: host.entityType === "company" ? ref : null,
      project: host.entityType === "project" ? ref : null,
      contact: row.contactId ? { id: row.contactId, name: contact?.label ?? null } : null,
      deal: row.dealId ? { id: row.dealId, title: deal?.label ?? null } : null,
      author: maybe(row.authorUserId),
      participants: row.participants.map((participant) => person(participant.userId)),
      // `scheduled`: planned in Operai ("Scheduled by ... for ..."); `cancelled`: the row stays and shows "Cancelled" (specs/20261126-meeting-scheduling AC-6.4, AC-6.5).
      meeting:
        row.meetingId === null
          ? null
          : { id: row.meetingId, href: `/meetings/m/${row.meetingId}`, scheduled: row.meetingScheduled, cancelled: row.meetingCancelled },
      // The date-time is shown to every reader of the task, whatever its details visibility (A1); a lookup elsewhere decides who gets the title.
      scheduledMeetings:
        row.type === "task"
          ? row.scheduledMeetings.map((line) => ({
              meetingId: line.meetingId,
              plannedStart: line.plannedStart.toISOString(),
              cancelled: line.cancelled,
            }))
          : [],
      task:
        row.type === "task"
          ? {
              dueDate: toDateOnly(row.dueDate),
              assignee: maybe(row.assigneeUserId),
              status: row.completedAt ? "done" : row.startedAt ? "in_progress" : "open",
              startedAt: row.startedAt?.toISOString() ?? null,
              startedBy: maybe(row.startedByUserId),
              completedAt: row.completedAt?.toISOString() ?? null,
              completedBy: maybe(row.completedByUserId),
              blockedBy: row.blockedBy.map(({ blocker }) => ({
                id: blocker.id,
                subject: blocker.subject,
                completed: blocker.completedAt !== null,
              })),
              blocked: row.blockedBy.some(({ blocker }) => blocker.completedAt === null),
              description: hidden ? null : ((row.description as Record<string, unknown> | null) ?? null),
              files: hidden ? [] : row.files.map((file) => toFileView(file, maybe)),
            }
          : null,
      ticket: row.ticketGuestId ? ticketOf(row.ticketGuestId, guest, ticketOwner) : null,
      may: mayFlags(host, open, row, userId),
      detailsVisibility: row.detailsVisibility,
      detailsHidden: hidden,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function toView(c: Caller, row: ActivityRow, session: HostSession) {
  const [view] = await toViews(c, [row], session);
  return view!;
}

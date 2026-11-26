/**
 * The `Meeting` a caller sees (specs/20261104-meetings plan.md § API contracts,
 * § Authorization "Action matrix", amendments A1, A2, A4, G1, G3, ADR 20261104-meetings-tool-shape-visibility-by-participation).
 *
 *   buildMeetingView   PURE: loaded facts + injected clock in, the contract's
 *                      `Meeting` out. Every derived field (status incl.
 *                      `interrupted`, audio state, `recording.lostMs`, frozen
 *                      passthrough, `capabilities`, every `can` flag) is decided
 *                      here, so the truth tables are testable without a database.
 *   loadMeetingView    the I/O around it: visibility (the identical 404), the
 *                      rows, people (display, soft), the creator's live identity
 *                      (frozen), the host label (soft). Handlers call this.
 *
 * `can` is a HINT for the UI; the server enforces every action again
 * (`assertCreatorControl` and friends). It is deliberately conservative: an
 * unknown fact (frozen: null) withholds a creator control, never grants one.
 */

import { db } from "../lib/db";
import type { Prisma } from "../lib/generated/prisma/client";
import { conflict } from "../lib/problem";
import { resolveIdentities as liveDisplayIdentities, requireIdentities as liveIdentities, toPersonRef, type Identity, type PersonRef } from "../lib/identities";
import { resolve as resolveAtHost } from "../hosts/client";
import { hostRegistry } from "../hosts/registry";
import { audioState, derivedStatus, lostMs, retryResume, type DerivedStatus, type LiveSession } from "./derived";
import { oldestSourceAt } from "./sources";
import { openMeeting, type Caller, type MeetingRole, type VisibilityDeps } from "./visibility";
import type { CancelledVia, InviteAnswer, MeetingFormat, MeetingLanguage, MeetingSource, MeetingStatus, NoticeEvent, ProcessingStage } from "../lib/generated/prisma/enums";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ViewCaller extends Caller {
  /** `holds(c, MEETING_ERASE)`: only ever used to delete (never to read). */
  readonly holdsErase: boolean;
  /** Whether `auth` answered (AC-10.6); echoed on the view. */
  readonly capabilities: "resolved" | "unavailable";
}

/** The `meeting` columns the view reads (a Prisma row satisfies it). */
export interface MeetingRecord {
  readonly id: string;
  readonly title: string;
  readonly format: MeetingFormat;
  readonly startsAt: Date;
  readonly language: MeetingLanguage;
  readonly source: MeetingSource;
  readonly status: MeetingStatus;
  readonly stage: ProcessingStage | null;
  readonly failureCode: string | null;
  readonly noSpeech: boolean;
  readonly creatorUserId: string;
  readonly hostApp: string | null;
  readonly hostEntityType: string | null;
  readonly hostEntityId: string | null;
  readonly hostVisible: boolean;
  readonly consentUserId: string | null;
  readonly consentAt: Date | null;
  readonly consentNoticeVersion: string | null;
  readonly durationMs: number | null;
  readonly audioCreatedAt: Date | null;
  readonly audioDeletedAt: Date | null;
  readonly processingStartedAt: Date | null;
  readonly transcriptVersion: number;
  /** When and why a `cancelled` meeting was cancelled; both set together, and only then (a CHECK constraint). */
  readonly cancelledAt: Date | null;
  readonly cancelledVia: CancelledVia | null;
  /** The planned end of a scheduled meeting (the planned start is `startsAt`); null on an unscheduled one. */
  readonly plannedEndsAt: Date | null;
  /** The schedule's `If-Match` / `ETag` version. */
  readonly scheduleVersion: number;
}

export interface ParticipantRecord {
  readonly id: string;
  readonly userId: string | null;
  readonly externalName: string | null;
  readonly externalOrganisation: string | null;
  /** The address invited: an external's is shown, an Operai user's (a snapshot of the directory's) never is. */
  readonly email: string | null;
  readonly answer: InviteAnswer | null;
}

/** The `calendar_event` columns the view reads. Its existence IS "scheduled" (plan § Data model). */
export interface CalendarEventRecord {
  readonly timeZone: string;
  readonly organiserUserId: string;
  readonly lastSyncedAt: Date | null;
  /** Set once when the event became a series in Google; the meeting is no longer followed. */
  readonly detachedAt?: Date | null;
}

export interface HostView {
  readonly app: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly state: "open" | "closed" | "missing" | "unavailable";
  readonly title: string | null;
  readonly href: string | null;
}

export interface ViewInput {
  readonly meeting: MeetingRecord;
  readonly role: MeetingRole;
  readonly caller: Pick<ViewCaller, "holdsAccess" | "holdsErase" | "capabilities">;
  /** The creator's live state: `true` deactivated, `false` active, `null` could not be checked. */
  readonly frozen: boolean | null;
  /** Display identities by id; a missing id reads as unknown. */
  readonly people: ReadonlyMap<string, Identity>;
  readonly participants: readonly ParticipantRecord[];
  /** The meeting's calendar event, if it has one (it is then a scheduled meeting). */
  readonly calendarEvent: CalendarEventRecord | null;
  /** The most recent recording session (with the G3 `capturedMs`), if any. */
  readonly latestSession: (LiveSession & { readonly capturedMs: number | null }) | null;
  /** Σ `durationMs` of STORED chunks, whole meeting. */
  readonly storedMs: number;
  /** Σ `durationMs` of STORED chunks of the latest session. */
  readonly latestSessionStoredMs: number;
  /** Any audio, chunk or text exists (G1: locks the source). */
  readonly hasContent: boolean;
  readonly summaryCount: number;
  readonly host: HostView | null;
  readonly hostVisibleOffered: boolean;
  /** A failed `manual`-policy notice (linked / changed), if any. */
  readonly failedHostNotice: { readonly event: "linked" | "changed" } | null;
  /** What the retry rule needs beyond the meeting row (AC-6.9): `audio.ogg`'s key and the oldest kept source. */
  readonly retry: { readonly audioKey: string | null; readonly oldestSourceAt: Date | null };
}

export interface CanFlags {
  edit: boolean;
  changeSource: boolean;
  changeLanguage: boolean;
  manageParticipants: boolean;
  link: boolean;
  setVisibility: boolean;
  capture: boolean;
  editTranscript: boolean;
  retryProcessing: boolean;
  deleteAudio: boolean;
  deleteMeeting: boolean;
  summarise: boolean;
  ask: boolean;
  retryHostNotice: boolean;
  /** Change the title, planned time, format, language and participants through `PATCH /meetings/{id}/schedule` (AC-4.1). */
  editSchedule: boolean;
  /** Cancel the meeting and its calendar event (AC-4.3). */
  cancel: boolean;
  /** Put this hosted draft on the creator's calendar (AC-7.1). */
  addToCalendar: boolean;
}

export type InviteAnswerView = "accepted" | "declined" | "tentative" | "noAnswer";

/** What a scheduled meeting adds to the view; `null` for a meeting that has no calendar event. */
export interface ScheduleView {
  /** = `scheduleVersion`; `PATCH /meetings/{id}/schedule` builds its `If-Match: "s<version>"` from it (the UI cannot read `ETag`). */
  version: number;
  plannedStart: string;
  plannedEnd: string;
  timeZone: string;
  organiser: PersonRef;
  /** False once the meeting left `draft`: "the event no longer follows this meeting" (AC-4.6). */
  following: boolean;
  lastSyncedAt: string | null;
}

export interface MeetingView {
  id: string;
  title: string;
  startsAt: string;
  format: MeetingFormat;
  status: DerivedStatus;
  host: HostView | null;
  summaryCount: number;
  creator: PersonRef;
  scheduled: boolean;
  schedule: ScheduleView | null;
  language: MeetingLanguage;
  source: MeetingSource;
  stage: ProcessingStage | null;
  failure: { code: string } | null;
  noSpeech: boolean;
  /** Never set for a `cancelled` meeting: its planned time is not a duration (AC-9.5). */
  durationMs: number | null;
  /** Set exactly when `status` is `cancelled` (AC-4.7). */
  cancelled: { at: string; via: CancelledVia } | null;
  role: MeetingRole;
  frozen: boolean | null;
  consent: { by: PersonRef; at: string; noticeVersion: string } | null;
  participants: (
    | { id: string; kind: "operai"; person: PersonRef; answer: InviteAnswerView | null }
    | { id: string; kind: "external"; name: string; organisation: string | null; email: string | null; answer: InviteAnswerView | null }
  )[];
  hostVisible: boolean;
  hostVisibleOffered: boolean;
  audio: { state: "kept"; until: string } | { state: "deleted" } | { state: "none" };
  recording: { live: boolean; durationMs: number; lostMs: number | null } | null;
  hostNotice: { state: "failed"; event: "linked" | "changed" } | null;
  transcriptVersion: number;
  capabilities: "resolved" | "unavailable";
  can: CanFlags;
}

// ─── The pure builder ────────────────────────────────────────────────────────

/** `can` of a cancelled meeting: everything off except deleting it, which keeps the rule it has for every status. */
function withdrawn(can: CanFlags): CanFlags {
  const off = Object.fromEntries(Object.keys(can).map((key) => [key, false])) as unknown as CanFlags;
  return { ...off, deleteMeeting: can.deleteMeeting };
}

const answerView = (answer: InviteAnswer | null): InviteAnswerView | null => (answer === null ? null : answer === "no_answer" ? "noAnswer" : answer);

const unknownPerson = (id: string): PersonRef => ({ id, name: null, status: "unknown" });

export function buildMeetingView(input: ViewInput, now: Date): MeetingView {
  const { meeting, role, caller, frozen, latestSession } = input;
  const person = (id: string): PersonRef => {
    const found = input.people.get(id);
    return found ? toPersonRef(found) : unknownPerson(id);
  };

  const status = derivedStatus(meeting.status, latestSession, now);
  const cancelled = status === "cancelled";
  const audio = audioState(meeting, now);
  const isCreator = role === "creator";

  const recording: MeetingView["recording"] = latestSession
    ? {
        live: status === "recording",
        durationMs: input.storedMs,
        // The creator's alone (G3); a lower bound, null when the tab never reported.
        lostMs: isCreator ? lostMs(latestSession.capturedMs, input.latestSessionStoredMs) : null,
      }
    : null;

  // ── `can` ──────────────────────────────────────────────────────────────────
  // Creator controls: creator ∧ creator NOT deactivated (unknown = withheld) ∧ meetings:access.
  const creatorOwn = isCreator && frozen === false;
  const creatorControl = creatorOwn && caller.holdsAccess;
  // Summaries and questions do not change the meeting's record: frozen is fine (AC-5.11).
  const entitled = caller.holdsAccess && status === "ready" && !meeting.noSpeech;
  const hasHost = meeting.hostApp !== null;
  // A scheduled meeting is one that has a calendar event; while it is a `draft` the event follows it, and its title, planned
  // time, format, language and participants are changed through the schedule route alone (AC-4.5, `use_schedule`).
  const scheduled = input.calendarEvent !== null;
  const detached = input.calendarEvent?.detachedAt != null;
  const scheduledDraft = scheduled && status === "draft";

  const live: CanFlags = {
    // For a scheduled draft `PATCH /meetings/{id}` no longer takes a title, a time, a format or a language: only what the other flags cover.
    edit: creatorControl && !scheduledDraft,
    changeSource: creatorControl && status === "draft" && !input.hasContent,
    changeLanguage: creatorControl && meeting.processingStartedAt === null && !scheduledDraft,
    manageParticipants: creatorControl && !scheduledDraft,
    // A scheduled meeting cannot be unlinked or relinked, and is not offered when linking (AC-4.8).
    link: creatorControl && !scheduled,
    setVisibility: creatorControl && hasHost && input.hostVisibleOffered,
    capture: creatorControl && (status === "draft" || status === "recording" || status === "interrupted"),
    editTranscript: creatorControl && status === "ready" && !meeting.noSpeech,
    // The retry route's own rule (AC-6.9): audio kept, or, after a prepare_audio failure, kept sources.
    retryProcessing: creatorControl && status === "failed" && retryResume({ ...input.retry, audioCreatedAt: meeting.audioCreatedAt, audioDeletedAt: meeting.audioDeletedAt }, now) !== null,
    // Removing your own data never depends on a grant (A4), but it never races a live recording or a running job.
    deleteAudio: creatorOwn && audio.state === "kept" && status !== "recording" && status !== "processing",
    deleteMeeting: creatorOwn || caller.holdsErase,
    summarise: entitled,
    ask: entitled,
    retryHostNotice: creatorControl && input.failedHostNotice !== null,
    editSchedule: creatorControl && scheduledDraft && !detached,
    cancel: creatorControl && scheduledDraft,
    addToCalendar: creatorControl && !scheduled && status === "draft" && hasHost,
  };
  // A cancelled meeting can be read and deleted, nothing else (AC-4.7): every flag but `deleteMeeting` is false, whatever
  // the other rules say (`changeLanguage` and `setVisibility` would otherwise stay true on a draft that never started).
  // Built from the keys of `live`, so a flag added later is false here until someone decides it is not.
  const can: CanFlags = cancelled ? withdrawn(live) : live;

  return {
    id: meeting.id,
    title: meeting.title,
    startsAt: meeting.startsAt.toISOString(),
    format: meeting.format,
    status,
    host: input.host,
    summaryCount: input.summaryCount,
    creator: person(meeting.creatorUserId),
    scheduled,
    schedule: input.calendarEvent
      ? {
          version: meeting.scheduleVersion,
          plannedStart: meeting.startsAt.toISOString(),
          // Always set on a scheduled meeting (the create paths write both); the start is the safe reading of one that is not.
          plannedEnd: (meeting.plannedEndsAt ?? meeting.startsAt).toISOString(),
          timeZone: input.calendarEvent.timeZone,
          organiser: person(input.calendarEvent.organiserUserId),
          following: status === "draft" && !detached,
          lastSyncedAt: input.calendarEvent.lastSyncedAt?.toISOString() ?? null,
        }
      : null,
    language: meeting.language,
    source: meeting.source,
    stage: status === "processing" ? meeting.stage : null,
    // On `failed`, and on a `draft` whose uploaded file was refused after processing began (AC-3.2): the reason stays until a new upload is minted.
    failure: (status === "failed" || status === "draft") && meeting.failureCode !== null ? { code: meeting.failureCode } : null,
    noSpeech: meeting.noSpeech,
    durationMs: cancelled ? null : (meeting.durationMs ?? (recording ? recording.durationMs : null)),
    cancelled:
      cancelled && meeting.cancelledAt !== null && meeting.cancelledVia !== null
        ? { at: meeting.cancelledAt.toISOString(), via: meeting.cancelledVia }
        : null,
    role,
    frozen,
    consent:
      meeting.consentUserId !== null && meeting.consentAt !== null && meeting.consentNoticeVersion !== null
        ? { by: person(meeting.consentUserId), at: meeting.consentAt.toISOString(), noticeVersion: meeting.consentNoticeVersion }
        : null,
    participants: input.participants.map((p) =>
      p.userId !== null
        ? { id: p.id, kind: "operai" as const, person: person(p.userId), answer: answerView(p.answer) }
        : {
            id: p.id,
            kind: "external" as const,
            name: p.externalName ?? "",
            organisation: p.externalOrganisation,
            // OWASP F5: an external's address goes to the creator and the Operai participants only; a host reader gets name and organisation.
            email: role === "creator" || role === "participant" ? p.email : null,
            answer: answerView(p.answer),
          },
    ),
    hostVisible: meeting.hostVisible,
    hostVisibleOffered: input.hostVisibleOffered,
    audio: audio.state === "kept" ? { state: "kept", until: audio.until.toISOString() } : audio,
    recording,
    hostNotice: isCreator && input.failedHostNotice ? { state: "failed", event: input.failedHostNotice.event } : null,
    transcriptVersion: meeting.transcriptVersion,
    capabilities: caller.capabilities,
    can,
  };
}

// ─── The loader ──────────────────────────────────────────────────────────────

export interface ViewDeps extends VisibilityDeps {
  /** Display lookup (fails soft). */
  readonly resolveIdentities?: typeof liveDisplayIdentities;
}

async function hostViewFor(meeting: MeetingRecord, authorization: string, deps: ViewDeps): Promise<{ host: HostView | null; offered: boolean }> {
  if (meeting.hostApp === null || meeting.hostEntityType === null || meeting.hostEntityId === null) {
    return { host: null, offered: false };
  }
  const ref = { app: meeting.hostApp, entityType: meeting.hostEntityType, entityId: meeting.hostEntityId };
  const definition = (deps.registry ?? hostRegistry()).get(ref.app, ref.entityType);
  const unavailable: HostView = { ...ref, state: "unavailable", title: null, href: null };
  // A host that left the registry cannot label anything.
  if (!definition) return { host: unavailable, offered: false };
  const offered = definition.offersHostVisible;

  // As the caller, live, soft: a label is never worth failing a read for.
  const answer = await (deps.resolveHost ?? resolveAtHost)(definition, authorization, [ref.entityId]);
  if (answer.state === "unavailable") return { host: unavailable, offered };
  const entity = answer.entities.get(ref.entityId);
  if (entity?.state === "open") {
    return { host: { ...ref, state: "open", title: entity.title ?? null, href: entity.href ?? null }, offered };
  }
  return { host: { ...ref, state: entity?.state ?? "unavailable", title: null, href: null }, offered };
}

/**
 * The view of meeting `id` for `caller`, or the identical 404 (AC-5.3).
 * `now` is a parameter so every derived field is testable.
 */
export async function loadMeetingView(id: string, caller: ViewCaller, now: Date, deps: ViewDeps = {}): Promise<MeetingView> {
  const { role } = await openMeeting(id, caller, deps);

  const [row, sessions, chunks, participants, summaryCount, segmentCount, failedNotice] = await Promise.all([
    db.meeting.findUniqueOrThrow({ where: { id }, include: { calendarEvent: { select: { timeZone: true, organiserUserId: true, lastSyncedAt: true, detachedAt: true } } } }),
    db.recordingSession.findFirst({ where: { meetingId: id }, orderBy: [{ startedAt: "desc" }, { id: "desc" }] }),
    db.recordingChunk.findMany({ where: { meetingId: id }, select: { sessionId: true, durationMs: true, storedAt: true } }),
    db.meetingParticipant.findMany({ where: { meetingId: id }, orderBy: { createdAt: "asc" } }),
    db.summary.count({ where: { meetingId: id } }),
    db.transcriptSegment.count({ where: { meetingId: id } }),
    role === "creator"
      ? db.hostNotice.findFirst({
          where: { meetingId: id, state: "failed", policy: "manual", event: { in: ["linked", "changed"] satisfies NoticeEvent[] } },
          orderBy: { seq: "desc" },
          select: { event: true },
        })
      : Promise.resolve(null),
  ]);

  let storedMs = 0;
  let latestSessionStoredMs = 0;
  for (const chunk of chunks) {
    if (chunk.storedAt === null) continue;
    storedMs += chunk.durationMs;
    if (chunk.sessionId === sessions?.id) latestSessionStoredMs += chunk.durationMs;
  }

  // The creator is looked up uncached and gate-grade: it decides `frozen`, and a
  // deactivated creator must never be shown by a cached name (AC-5.10, AC-5.13).
  let creatorIdentity: Identity | null = null;
  try {
    creatorIdentity = (await (deps.requireIdentities ?? liveIdentities)(caller.authorization, [row.creatorUserId])).get(row.creatorUserId) ?? null;
  } catch {
    creatorIdentity = null;
  }
  const frozen = creatorIdentity?.status === "deleted" ? true : creatorIdentity?.status === "active" ? false : null;

  const personIds = new Set<string>([row.creatorUserId]);
  if (row.consentUserId) personIds.add(row.consentUserId);
  if (row.calendarEvent) personIds.add(row.calendarEvent.organiserUserId);
  for (const p of participants) if (p.userId) personIds.add(p.userId);
  const people = new Map(await (deps.resolveIdentities ?? liveDisplayIdentities)(caller.authorization, [...personIds]));
  if (creatorIdentity) people.set(row.creatorUserId, creatorIdentity);

  const { host, offered } = await hostViewFor(row, caller.authorization, deps);
  const failedHostNotice = failedNotice && (failedNotice.event === "linked" || failedNotice.event === "changed") ? { event: failedNotice.event } : null;

  return buildMeetingView(
    {
      meeting: row,
      role,
      caller,
      frozen,
      people,
      participants,
      calendarEvent: row.calendarEvent,
      latestSession: sessions,
      storedMs,
      latestSessionStoredMs,
      hasContent: row.audioKey !== null || row.audioCreatedAt !== null || chunks.length > 0 || segmentCount > 0,
      summaryCount,
      host,
      hostVisibleOffered: offered,
      failedHostNotice,
      retry: { audioKey: row.audioKey, oldestSourceAt: row.status === "failed" ? await oldestSourceAt(db, id) : null },
    },
    now,
  );
}

/**
 * The `ETag` of a scheduled meeting's response: `"s<scheduleVersion>"`, the number `schedule.version` carries in the body of
 * the same response. Nothing for an unscheduled meeting, which has no schedule to be conditional on.
 */
export function scheduleEtag(view: Pick<MeetingView, "schedule">): Record<string, string> {
  return view.schedule ? { ETag: `"s${view.schedule.version}"` } : {};
}

// ─── Scheduled meetings: the rules of the existing routes (AC-4.5, AC-4.6, AC-4.8) ────────────────────────────────

/**
 * Whether meeting `id` is scheduled (has a calendar event; a cancelled one still does) and its stored status, or `null`
 * when it is gone. `client` is `db`, or the transaction already holding the meeting lock.
 */
export async function scheduleStateOf(
  client: Pick<Prisma.TransactionClient, "meeting">,
  id: string,
): Promise<{ readonly scheduled: boolean; readonly status: MeetingStatus } | null> {
  const row = await client.meeting.findUnique({ where: { id }, select: { status: true, calendarEvent: { select: { meetingId: true } } } });
  return row ? { scheduled: row.calendarEvent !== null, status: row.status } : null;
}

/** 409: what the schedule owns is changed through `PATCH /meetings/{id}/schedule`, which also tells Google. */
export const useSchedule = () => conflict("use_schedule", "This meeting is on the calendar: change it through its schedule");

/** 409: a scheduled meeting stays on its host until it is cancelled or deleted (AC-4.8). */
export const scheduledHostLocked = () => conflict("scheduled_host_locked", "A scheduled meeting cannot be moved to another host or taken off its host");

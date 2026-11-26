/**
 * The sync merge (specs/20261126-meeting-scheduling plan.md § Sync from Google, T25): a PURE function. Given the stored
 * state of one followed meeting and ONE Google item for its event, it says what to apply: nothing, "detach", or a change.
 * No clock, no database, no logging: the `calendar_sync` job (T26) reads the state under `lockMeeting`, calls this, and
 * does the writes, notices and reminders the result asks for.
 *
 * The rules, in the order they are checked (the order is part of the contract):
 *   1. the meeting is not `draft` (a cancelled meeting is not `draft` either) -> ignore, nothing in Google changes it (AC-5.6);
 *   1b. the event was detached earlier (`detached`) -> ignore, whatever the item says (plan amendment 7 d);
 *   2. the item has a non-empty `recurrence` or a `recurringEventId` -> `detach` (spec A9): nothing is applied now, and
 *      nothing on any later item that still carries them (the function is stateless, so every such item detaches);
 *   3. the item's `updated` is not strictly after the stored `googleUpdatedAt` -> ignore (AC-5.9: a replay, an echo of our
 *      own write and an older item are all no-ops, so items applied in any order end in the latest version's state);
 *   4. `status = cancelled` -> cancel, and nothing else of the item is read (AC-5.2);
 *   5. otherwise the time (AC-5.1) and the title (AC-5.3) are taken as they are, answers are mapped (AC-5.4).
 *
 * Choices the plan leaves open (the T26 caller can rely on them):
 *   - A time is taken as it is, past or longer than 3 h (A9). Only what cannot be stored is skipped: a `dateTime` that is not
 *     an RFC 3339 instant with an offset (an all-day event has `date`), or an end that is not after the start (the
 *     `plannedEndsAt > startsAt` CHECK). Only one side present -> the other side keeps its stored value.
 *   - A title is trimmed, NUL characters (which Postgres refuses) removed, clipped to 200 code points, trimmed again. A
 *     missing or blank summary leaves the stored title.
 *   - Answers go by lower-cased email onto the stored participants. Attendees that are not participants are ignored and
 *     nobody is added or removed (AC-5.5). The organiser's own entry (`organizer` / `self`, or the organiser's email) is
 *     not mapped. `needsAction` -> `no_answer`. A missing or unknown `responseStatus` leaves the stored answer.
 *     `answeredAt` is the item's `updated` for a real answer, null for `no_answer`.
 *   - A newer item that changes nothing we show (a description edit, say) is still `apply` with the bookkeeping fields
 *     (`etag`, `googleUpdatedAt`) and no change, so the ordering guard moves forward.
 *   - A cancelled item with no `updated` (Google may send a bare tombstone) is applied: a cancellation is terminal, and
 *     it cannot be ordered, so it is not dropped.
 *   - An item that is not newer-decidable (no/invalid `updated` and not cancelled) is ignored: it cannot be ordered.
 */

import type { CalendarEvent, ResponseStatus } from "./calendarClient";

export const MAX_TITLE_LENGTH = 200;

export type StoredAnswer = "no_answer" | "accepted" | "declined" | "tentative";

export interface MergeMeeting {
  /** `MeetingStatus`; only `draft` follows Google. */
  readonly status: string;
  readonly title: string;
  readonly startsAt: Date;
  readonly plannedEndsAt: Date | null;
}

export interface MergeParticipant {
  readonly id: string;
  /** Null for a participant with no address (never matched). */
  readonly email: string | null;
  /** Null on a participant that has not been invited yet. */
  readonly answer: StoredAnswer | null;
}

export interface MergeState {
  readonly meeting: MergeMeeting;
  /** The stored ordering guard (`calendar_event.googleUpdatedAt`). */
  readonly googleUpdatedAt: Date;
  /** The organiser's email: their own answer is never mapped. */
  readonly organiserEmail: string;
  readonly participants: readonly MergeParticipant[];
  /** The event was detached earlier (`calendar_event.detachedAt` is set): it is never followed again. Optional so a caller that does not know reads as not detached. */
  readonly detached?: boolean;
}

export type IgnoreReason = "not_draft" | "stale" | "unordered" | "detached";

export interface AnswerChange {
  readonly participantId: string;
  readonly answer: StoredAnswer;
  readonly answeredAt: Date | null;
}

export interface MergeChange {
  /** The event was cancelled or deleted in Google: when true no other field is set. */
  readonly cancel: boolean;
  readonly startsAt?: Date;
  readonly plannedEndsAt?: Date;
  readonly title?: string;
  /** Only answers that differ from the stored ones. */
  readonly answers: readonly AnswerChange[];
  /** True when the start or the end differs from the stored one (-> reminders, `changed` notices, version + 1). */
  readonly timeChanged: boolean;
  readonly titleChanged: boolean;
  /** To store as `calendar_event.etag`. */
  readonly etag: string;
  /** To store as `calendar_event.googleUpdatedAt`; null only for a cancelled item that carried no `updated` (keep the stored one). */
  readonly googleUpdatedAt: Date | null;
}

export type MergeResult =
  | { readonly kind: "ignore"; readonly reason: IgnoreReason }
  | { readonly kind: "detach" }
  | { readonly kind: "apply"; readonly change: MergeChange };

const ANSWERS: Readonly<Record<ResponseStatus, StoredAnswer>> = {
  needsAction: "no_answer",
  accepted: "accepted",
  declined: "declined",
  tentative: "tentative",
};

const RFC3339_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;

function instant(time: { readonly dateTime?: string } | undefined): Date | undefined {
  const text = time?.dateTime;
  if (typeof text !== "string" || !RFC3339_WITH_OFFSET.test(text)) return undefined;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : new Date(ms);
}

function updatedOf(item: CalendarEvent): Date | undefined {
  const text = (item as { updated?: unknown }).updated;
  if (typeof text !== "string") return undefined;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : new Date(ms);
}

/** Trimmed, NUL removed, clipped to 200 code points (never inside a surrogate pair), trimmed again. */
export function normaliseTitle(summary: string): string {
  const trimmed = summary.replaceAll("\u0000", "").trim();
  const points = Array.from(trimmed);
  return (points.length > MAX_TITLE_LENGTH ? points.slice(0, MAX_TITLE_LENGTH).join("") : trimmed).trim();
}

function isRecurring(item: CalendarEvent): boolean {
  const rules = (item as { recurrence?: unknown }).recurrence;
  const parent = (item as { recurringEventId?: unknown }).recurringEventId;
  return (Array.isArray(rules) && rules.length > 0) || (typeof parent === "string" && parent.length > 0);
}

export function mergeGoogleItem(state: MergeState, item: CalendarEvent): MergeResult {
  if (state.meeting.status !== "draft") return { kind: "ignore", reason: "not_draft" };
  // Permanent (plan amendment 7 d): once detached, nothing of any item is read, whatever it says.
  if (state.detached === true) return { kind: "ignore", reason: "detached" };
  if (isRecurring(item)) return { kind: "detach" };

  const updated = updatedOf(item);
  const cancelled = item.status === "cancelled";
  if (updated === undefined) {
    if (!cancelled) return { kind: "ignore", reason: "unordered" };
  } else if (updated.getTime() <= state.googleUpdatedAt.getTime()) {
    return { kind: "ignore", reason: "stale" };
  }

  const bookkeeping = { etag: item.etag, googleUpdatedAt: updated ?? null };

  if (cancelled) {
    return {
      kind: "apply",
      change: { cancel: true, answers: [], timeChanged: false, titleChanged: false, ...bookkeeping },
    };
  }

  // Time (AC-5.1): as it is. Skip only what cannot be stored.
  const start = instant(item.start);
  const end = instant(item.end);
  const nextStart = start ?? state.meeting.startsAt;
  const nextEnd = end ?? state.meeting.plannedEndsAt ?? undefined;
  let startsAt: Date | undefined;
  let plannedEndsAt: Date | undefined;
  if ((start || end) && nextEnd !== undefined && nextEnd.getTime() > nextStart.getTime()) {
    if (nextStart.getTime() !== state.meeting.startsAt.getTime()) startsAt = nextStart;
    if (nextEnd.getTime() !== state.meeting.plannedEndsAt?.getTime()) plannedEndsAt = nextEnd;
  }

  // Title (AC-5.3).
  let title: string | undefined;
  if (typeof item.summary === "string") {
    const next = normaliseTitle(item.summary);
    if (next.length > 0 && next !== state.meeting.title) title = next;
  }

  // Answers (AC-5.4, AC-5.5): by lower-cased email, onto existing participants only.
  const organiser = state.organiserEmail.trim().toLowerCase();
  const byEmail = new Map<string, MergeParticipant>();
  for (const p of state.participants) {
    if (p.email === null) continue;
    const key = p.email.trim().toLowerCase();
    if (!byEmail.has(key)) byEmail.set(key, p);
  }
  const seen = new Set<string>();
  const answers: AnswerChange[] = [];
  for (const attendee of item.attendees ?? []) {
    if (typeof attendee?.email !== "string") continue;
    const email = attendee.email.trim().toLowerCase();
    if (attendee.organizer === true || attendee.self === true || email === organiser) continue;
    const participant = byEmail.get(email);
    if (!participant || seen.has(email)) continue;
    seen.add(email);
    const status = attendee.responseStatus;
    const answer = typeof status === "string" && Object.hasOwn(ANSWERS, status) ? ANSWERS[status] : undefined;
    if (answer === undefined || answer === participant.answer) continue;
    answers.push({ participantId: participant.id, answer, answeredAt: answer === "no_answer" ? null : (updated ?? null) });
  }

  return {
    kind: "apply",
    change: {
      cancel: false,
      ...(startsAt ? { startsAt } : {}),
      ...(plannedEndsAt ? { plannedEndsAt } : {}),
      ...(title !== undefined ? { title } : {}),
      answers,
      timeChanged: startsAt !== undefined || plannedEndsAt !== undefined,
      titleChanged: title !== undefined,
      ...bookkeeping,
    },
  };
}

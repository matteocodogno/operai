/**
 * Request and response schemas shared by the meeting route groups (specs/20261104-meetings
 * plan.md § API contracts). The response shapes are built by `view.ts` / `rows.ts`
 * (typed there), so here they are documented for OpenAPI without being re-declared.
 */

import { z } from "@hono/zod-openapi";
import { validateSchedule, type FieldError, type FieldErrorCode } from "../calendar/validate";
import { unprocessable } from "../lib/problem";
import type { MeetingView } from "./view";
import type { MeetingRow } from "./rows";

export const MeetingSchema = z
  .custom<MeetingView>((value) => typeof value === "object" && value !== null)
  .openapi({ type: "object", description: "The Meeting of specs/20261104-meetings plan.md § API contracts" });

export const MeetingRowSchema = z
  .custom<MeetingRow>((value) => typeof value === "object" && value !== null)
  .openapi({ type: "object", description: "A MeetingRow of specs/20261104-meetings plan.md § API contracts" });

/** `{ app, entityType, entityId }`: a reference to an entity in a host tool. */
export const HostRefSchema = z
  .object({
    app: z.string().trim().min(1).max(64),
    entityType: z.string().trim().min(1).max(64),
    entityId: z.string().trim().min(1).max(64),
  })
  .openapi("HostRef");

export const MEETING_FORMATS = ["in_person", "online"] as const;
export const MEETING_LANGUAGES = ["en", "it"] as const;
export const MEETING_SOURCES = ["recorded", "uploaded", "text"] as const;
/** The statuses a row can show, `cancelled` included (specs/20261126-meeting-scheduling AC-4.7). */
export const DERIVED_STATUSES = ["draft", "recording", "interrupted", "processing", "ready", "failed", "cancelled"] as const;

/** AC-1.3: title 1 to 200 characters (after trimming). */
export const TitleSchema = z.string().trim().min(1).max(200);

/** An ISO 8601 instant with an offset; may be in the past (AC-1.3). */
export const InstantSchema = z.string().datetime({ offset: true });

// ─── Participants (AC-2.4, AC-2.5, AC-7.3) ───────────────────────────────────

/** AC-5.1 (specs/20261104-meetings): people added, the creator not counted (A2). */
export const MAX_PARTICIPANTS = 30;

/**
 * One entry of a participant list: an Operai user (`userId`) or an external (`name`, optional `organisation`, optional
 * `email`). The address is typed `unknown` ON PURPOSE: its shape is judged by `externalEmailErrors`, so a bad address is
 * always `participants[i].email` with a code (what the schedule form maps to its copy), never zod's dotted path.
 */
export const ParticipantEntry = z
  .object({
    userId: z.string().trim().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    organisation: z.string().trim().max(100).nullish(),
    email: z.unknown().optional().openapi({ type: "string", description: "An external's address (optional on an unscheduled meeting, required on a scheduled one); stored lower-case." }),
  })
  .strict()
  .superRefine((entry, ctx) => {
    // Exactly one kind: an Operai user (`userId`) or an external (`name`, optional `organisation`).
    const isUser = entry.userId !== undefined;
    const isExternal = entry.name !== undefined;
    if (isUser === isExternal) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Give either a userId or a name" });
    } else if (isUser && entry.organisation != null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["organisation"], message: "An Operai user has no organisation here" });
    } else if (isUser && entry.email != null) {
      // An Operai user's address is the directory's, taken when the invitation is sent: never typed.
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["email"], message: "An Operai user has no email here" });
    }
  });
export type ParticipantEntryInput = z.infer<typeof ParticipantEntry>;

// One fixed, valid schedule around the address under test: `validateSchedule` stays the ONE place that knows what an
// address is (T15, shared by create, add-to-calendar and change), and this asks it about nothing else.
const PROBE_NOW = new Date("2000-01-01T00:00:00.000Z");
const PROBE_BASE = {
  title: "-",
  format: "online",
  language: "en",
  plannedStart: "2000-01-01T01:00:00.000Z",
  plannedEnd: "2000-01-01T02:00:00.000Z",
  timeZone: "UTC",
} as const;

/** An address as `validateSchedule` judges it: the trimmed value, or the code of its first problem. */
function judgeEmail(raw: unknown): { value: string } | { code: FieldErrorCode } {
  const result = validateSchedule(
    { ...PROBE_BASE, participants: [{ kind: "external", name: "-", email: raw }] },
    { now: () => PROBE_NOW, creatorUserId: "-" },
  );
  if (result.ok) {
    const [only] = result.value.participants;
    return only?.kind === "external" ? { value: only.email } : { code: "invalid" };
  }
  return { code: result.errors.find((e) => e.field === "participants[0].email")?.code ?? "invalid" };
}

/**
 * The addresses of a participant list, stored shape (trimmed, lower-case), by position; and every address problem at once.
 * A blank or absent address is simply none here: whether one is required is the scheduled meeting's rule (T16/T18), not an
 * unscheduled meeting's. Two externals with the same address (any case) are a `duplicate` on the later.
 */
export function externalEmails(entries: readonly ParticipantEntryInput[]): { emails: (string | null)[]; errors: FieldError[] } {
  const emails: (string | null)[] = [];
  const errors: FieldError[] = [];
  const seen = new Set<string>();
  for (const [i, entry] of entries.entries()) {
    const raw = entry.email;
    if (entry.name === undefined || raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
      emails.push(null);
      continue;
    }
    const judged = judgeEmail(raw);
    if ("code" in judged) {
      errors.push({ field: `participants[${i}].email`, code: judged.code });
      emails.push(null);
      continue;
    }
    const email = judged.value.toLowerCase();
    if (seen.has(email)) errors.push({ field: `participants[${i}].email`, code: "duplicate" });
    seen.add(email);
    emails.push(email);
  }
  return { emails, errors };
}

/** 422 `validation` `{ field, errors: [{ field, code }] }`, the shape of the schedule routes (plan amendment 3). */
export const addressesRefused = (errors: readonly FieldError[]) =>
  unprocessable("One or more email addresses are not valid", { field: errors[0]?.field ?? "participants", errors }, "validation");

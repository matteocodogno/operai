/**
 * The schedule validator (specs/20261126-meeting-scheduling AC-1.3, AC-2.1, AC-2.4, AC-2.5, AC-7.3).
 *
 * Pure: no I/O, no ambient clock. The same function validates the body of `POST /meetings/schedule`
 * (T16), `POST /meetings/{id}/schedule` (T18, "Add to calendar") and the merged result of
 * `PATCH /meetings/{id}/schedule` (T19), so the three can never disagree on a rule.
 *
 * Failure is `errors: [{ field, code }]` with codes only and no message text (plan amendment 3: the
 * UI, T42, maps each code to its copy). EVERY invalid field is reported in one pass, in a stable order
 * (title, format, language, plannedStart, plannedEnd, timeZone, participants, then participants[i]...).
 *
 * Field names: `title`, `format`, `language`, `plannedStart`, `plannedEnd`, `timeZone`, `participants`
 * (the list as a whole), `participants[i]` (an unusable entry), `participants[i].userId|name|organisation|email`.
 *
 * Codes: `required` (missing/empty), `invalid` (wrong type, shape or value), `too_long`, `not_in_future`,
 * `not_after_start`, `too_many`, `duplicate`, `is_creator`.
 *
 * Notes on decisions the plan left open:
 * - A planned time must be an ISO 8601 date-time WITH an offset (`Z` or `+hh:mm`): an offset-less value
 *   is ambiguous and the caller's `timeZone` is a display/recurrence zone, not a parser hint.
 * - `timeZone` is returned in the canonical spelling `Intl` resolves, so a value like `europe/rome` is
 *   accepted and normalised, while offsets (`+01:00`) are refused: Google needs an IANA name.
 * - Control characters (CR/LF included) are refused in title, name and organisation: they end up in the
 *   Google event summary / attendee display names.
 * - Unknown extra properties are ignored and dropped from the result.
 */

export const MAX_TITLE_LENGTH = 200;
export const MAX_NAME_LENGTH = 100;
export const MAX_ORGANISATION_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
/** AC-2.1 / A2: people added, the creator NOT counted (the same limit as meetings `MAX_PARTICIPANTS`). */
export const MAX_SCHEDULE_PARTICIPANTS = 30;
export const MAX_DURATION_MS = 3 * 60 * 60 * 1000;

export type FieldErrorCode =
  | "required"
  | "invalid"
  | "too_long"
  | "not_in_future"
  | "not_after_start"
  | "too_many"
  | "duplicate"
  | "is_creator";

export type FieldError = { field: string; code: FieldErrorCode };

export type ScheduleParticipant =
  | { kind: "user"; userId: string }
  | { kind: "external"; name: string; organisation: string | null; email: string };

export type ValidSchedule = {
  title: string;
  format: "in_person" | "online";
  language: "en" | "it";
  plannedStart: Date;
  plannedEnd: Date;
  timeZone: string;
  participants: ScheduleParticipant[];
};

export type ValidationContext = {
  /** The injected clock: "start in the future" is judged against this, never `Date.now()`. */
  now: () => Date;
  /** The caller; refused when listed among the participants (AC-2.1). */
  creatorUserId: string;
};

export type ValidationResult = { ok: true; value: ValidSchedule } | { ok: false; errors: FieldError[] };

// Cc = control characters (CR/LF included); Zl/Zp = Unicode line and paragraph separators.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A trimmed bounded text: `required` when absent/blank, `invalid` for a non-string or control character. */
const text = (raw: unknown, max: number): { value: string } | { code: FieldErrorCode } => {
  if (raw === undefined || raw === null) return { code: "required" };
  if (typeof raw !== "string") return { code: "invalid" };
  const value = raw.trim();
  if (value === "") return { code: "required" };
  if (CONTROL.test(value)) return { code: "invalid" };
  if ([...value].length > max) return { code: "too_long" };
  return { value };
};

/** Parses an ISO 8601 date-time with an explicit offset; null when malformed or not a real instant. */
const parseInstant = (raw: string): Date | null => {
  const m = ISO_DATE_TIME.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, off = "Z"] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  if (day < 1 || day > new Date(Date.UTC(Number(y), month, 0)).getUTCDate()) return null;
  if (off !== "Z" && (Number(off.slice(1, 3)) > 23 || Number(off.slice(4, 6)) > 59)) return null;
  const at = new Date(raw.trim());
  return Number.isNaN(at.getTime()) ? null : at;
};

/** The canonical IANA spelling of a zone, or null. Offsets are not zones. */
const canonicalTimeZone = (raw: string): string | null => {
  const zone = raw.trim();
  if (zone === "" || /^[+-]/.test(zone) || CONTROL.test(zone)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
};

/** Pragmatic address check: one `@`, dot-atom local part, dotted ASCII domain; no whitespace or quotes. */
const emailCheck = (raw: unknown): { value: string } | { code: FieldErrorCode } => {
  if (raw === undefined || raw === null) return { code: "required" };
  if (typeof raw !== "string") return { code: "invalid" };
  const value = raw.trim();
  if (value === "") return { code: "required" };
  if (value.length > MAX_EMAIL_LENGTH) return { code: "too_long" };
  const at = value.indexOf("@");
  if (at < 1 || at !== value.lastIndexOf("@")) return { code: "invalid" };
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART.test(local)) return { code: "invalid" };
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || /^\d+$/.test(labels[labels.length - 1] ?? "")) {
    return { code: "invalid" };
  }
  return { value };
};

export const validateSchedule = (input: unknown, ctx: ValidationContext): ValidationResult => {
  if (!isRecord(input)) return { ok: false, errors: [{ field: "body", code: "invalid" }] };
  const errors: FieldError[] = [];
  const fail = (field: string, code: FieldErrorCode) => errors.push({ field, code });

  const title = text(input.title, MAX_TITLE_LENGTH);
  if ("code" in title) fail("title", title.code);

  const format = input.format === "in_person" || input.format === "online" ? input.format : null;
  if (!format) fail("format", input.format === undefined || input.format === null ? "required" : "invalid");

  const language = input.language === "en" || input.language === "it" ? input.language : null;
  if (!language) fail("language", input.language === undefined || input.language === null ? "required" : "invalid");

  const instant = (field: "plannedStart" | "plannedEnd"): Date | null => {
    const raw = input[field];
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
      fail(field, "required");
      return null;
    }
    const at = typeof raw === "string" ? parseInstant(raw) : null;
    if (!at) fail(field, "invalid");
    return at;
  };
  const start = instant("plannedStart");
  const end = instant("plannedEnd");
  if (start && start.getTime() <= ctx.now().getTime()) fail("plannedStart", "not_in_future");
  if (start && end) {
    const span = end.getTime() - start.getTime();
    if (span <= 0) fail("plannedEnd", "not_after_start");
    else if (span > MAX_DURATION_MS) fail("plannedEnd", "too_long");
  }

  let timeZone: string | null = null;
  if (input.timeZone === undefined || input.timeZone === null || (typeof input.timeZone === "string" && input.timeZone.trim() === "")) {
    fail("timeZone", "required");
  } else {
    timeZone = typeof input.timeZone === "string" ? canonicalTimeZone(input.timeZone) : null;
    if (!timeZone) fail("timeZone", "invalid");
  }

  const participants: ScheduleParticipant[] = [];
  if (!Array.isArray(input.participants)) {
    fail("participants", input.participants === undefined || input.participants === null ? "required" : "invalid");
  } else {
    const list: unknown[] = input.participants;
    if (list.length > MAX_SCHEDULE_PARTICIPANTS) fail("participants", "too_many");
    const seenUsers = new Set<string>();
    const seenEmails = new Set<string>();
    for (const [i, entry] of list.entries()) {
      const at = `participants[${i}]`;
      if (!isRecord(entry)) {
        fail(at, "invalid");
        continue;
      }
      if (entry.kind === "user") {
        const id = text(entry.userId, 64);
        if ("code" in id) fail(`${at}.userId`, id.code);
        else if (id.value === ctx.creatorUserId) fail(`${at}.userId`, "is_creator");
        else if (seenUsers.has(id.value)) fail(`${at}.userId`, "duplicate");
        else {
          seenUsers.add(id.value);
          participants.push({ kind: "user", userId: id.value });
        }
      } else if (entry.kind === "external") {
        let bad = false;
        const name = text(entry.name, MAX_NAME_LENGTH);
        if ("code" in name) (fail(`${at}.name`, name.code), (bad = true));
        let organisation: string | null = null;
        if (entry.organisation !== undefined && entry.organisation !== null) {
          const org = text(entry.organisation, MAX_ORGANISATION_LENGTH);
          // a blank organisation is simply none
          if ("value" in org) organisation = org.value;
          else if (org.code !== "required") (fail(`${at}.organisation`, org.code), (bad = true));
        }
        const email = emailCheck(entry.email);
        let normalised = "";
        if ("code" in email) (fail(`${at}.email`, email.code), (bad = true));
        else {
          normalised = email.value.toLowerCase();
          if (seenEmails.has(normalised)) (fail(`${at}.email`, "duplicate"), (bad = true));
          else seenEmails.add(normalised);
        }
        if (!bad && "value" in name && "value" in email) {
          participants.push({ kind: "external", name: name.value, organisation, email: email.value });
        }
      } else {
        fail(`${at}.kind`, entry.kind === undefined ? "required" : "invalid");
      }
    }
  }

  if (errors.length > 0 || !title || !("value" in title) || !format || !language || !start || !end || !timeZone) {
    return { ok: false, errors };
  }
  return { ok: true, value: { title: title.value, format, language, plannedStart: start, plannedEnd: end, timeZone, participants } };
};

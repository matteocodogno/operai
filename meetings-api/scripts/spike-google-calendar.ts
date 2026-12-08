/**
 * T1, the Google Calendar spike (specs/20261126-meeting-scheduling plan.md § Risks R1 and R2, § Google client;
 * owner-steps.md § 6.1 and § 6.2). A RELEASE GATE run BY THE OWNER, not a test: it drives the REAL Calendar API as a Workspace
 * TEST user through domain-wide delegation, once under each of the four candidate scopes, and answers two questions:
 *
 *   R1  which scope pair covers every method the plan uses (the preferred pair, or the fallback for the failing group), and
 *   R2  whether Google accepts a push channel on `meetings-api.operai.welld.io`.
 *
 * Per scope it mints a delegated token for EXACTLY that scope (JWT assertion with `sub` = the test user) and runs:
 *
 *   events scopes   {calendar.events.owned, calendar.events}
 *                   events.insert (with conferenceData.createRequest, sendUpdates=none) · events.get · events.list (the first-sync
 *                   walk that yields a syncToken) · events.patch · events.list with the syncToken (the delta holds our event) ·
 *                   events.list with an INVALID syncToken (must answer 410) · events.watch on the notifications URL ·
 *                   channels.stop · events.delete
 *   freebusy scopes {calendar.events.freebusy, calendar.freebusy}
 *                   freebusy.query for the second account, as the test user
 *
 * It prints the method x scope matrix (markdown) on stdout and the suggested scope pair. Progress goes to stderr and carries no
 * identifier. Everything it creates is removed on exit, also after a failure, a refusal from Google or Ctrl-C: the test event is
 * deleted and the watch channel stopped (a failed cleanup is reported with the spike's own event id, never with an address).
 * The test event is `transparency: transparent` with no attendees and `sendUpdates=none`, so nobody is notified and nobody's
 * free/busy changes.
 *
 * ── Exact invocation (owner) ────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Inputs come ONLY from the process environment. The script takes NO arguments (it refuses any: a key on a command line lands in
 * `ps` and in shell history) and never reads a key from a file path. The key is the base64 of the service account's JSON key, the
 * same encoding as the Railway secret `MEETINGS_CALENDAR_SA_KEY`.
 *
 *   SPIKE_CALENDAR_SA_KEY_B64            base64 of the calendar service account JSON key (secret; never printed)
 *   SPIKE_TEST_USER_EMAIL                the Workspace TEST user to impersonate (delegation `sub`)
 *   SPIKE_SECOND_ACCOUNT_EMAIL           a second test or colleague account whose free/busy is queried; must differ from the first
 *   SPIKE_TEST_USER_IS_DISPOSABLE=yes    your confirmation that the first account is a test user, not a person's calendar
 *   SPIKE_DRY_RUN=1                      (optional) validate the inputs and print the plan; NO network call, no token
 *   SPIKE_AI_SERVICE_ACCOUNT_EMAIL       (optional) client_email of the Speech/Vertex service account; the run is refused if the
 *                                        key is that account (a leak of this key reaches every calendar of the domain)
 *
 * Refused outright: any command-line argument; NODE_ENV=production; a Railway environment; a key whose client_email equals
 * SPIKE_AI_SERVICE_ACCOUNT_EMAIL or the one inside MEETINGS_GCP_SERVICE_ACCOUNT_KEY when that variable is in the environment.
 *
 * With 1Password (the value goes from the vault straight into this one process: it is expanded by the shell after history is
 * recorded, it is not an argument of `bun`, and it is not exported to your shell):
 *
 *   cd meetings-api
 *   SPIKE_CALENDAR_SA_KEY_B64="$(op read 'op://<vault>/<item>/<field>')" \
 *   SPIKE_TEST_USER_EMAIL='<test-user>@<workspace-domain>' \
 *   SPIKE_SECOND_ACCOUNT_EMAIL='<second-account>@<workspace-domain>' \
 *   SPIKE_TEST_USER_IS_DISPOSABLE=yes \
 *   mise exec bun@latest -- bun scripts/spike-google-calendar.ts
 *
 * With another password manager that copies to the clipboard, replace the first value with "$(pbpaste)" and clear the clipboard
 * afterwards (`pbcopy </dev/null`). Never type or paste the key on the command line itself. Do a first pass with
 * `SPIKE_DRY_RUN=1` added to see the inputs accepted. Run it from a terminal whose environment does not carry production
 * secrets (direnv in `meetings-api/` is fine: the script reads only the variables above).
 *
 * Exit code: 0 every cell passed; 2 the matrix ran with failures (that IS the finding: read it); 3 something it created could not
 * be removed (delete the event it names by hand in the test user's calendar; a channel ends by itself at its 10-minute ttl);
 * 1 refused or failed to start.
 *
 * ── What it writes ──────────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * `meetings-api/test-fixtures/google-calendar/recorded/<scope>.<call>.json` and `matrix.md`, only after every file passed a
 * leak check, and only SCRUBBED (T1, `scrubValue`): a string survives only under a key of an ALLOW-LIST and when it has the
 * expected shape (a status word, an ISO time, a reason code); every other string, in particular every email, summary,
 * description, name, id, etag, link, token, sync or page token, conference id, URL, pin and error message, becomes `[scrubbed]`;
 * emails and object keys that are emails become `person-N@example.test`; attendees keep only their answer and flags; the
 * calendar's other events keep only their status; busy intervals keep only their count; response headers keep their NAMES, never
 * a value; the single id kept is the spike's own test event id. Review the files before committing them: the run does NOT commit.
 * The matrix is the outcome of T1: copy it, dated, with the chosen pair, into the plan note under § Risks R1/R2 (via the
 * orchestrator).
 *
 * Cost and effect: about forty Calendar API calls and four token exchanges, no money. It touches only `calendars/primary` of the
 * test user and the channels it registers.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { JWT, gaxios } from "google-auth-library";
import { parseServiceAccountKey, type ServiceAccountKey } from "../src/lib/residency";

// ─── Constants (the plan's table; a test compares them with `src/lib/env.ts` and `googleCalendar.ts`) ──────────────────

export const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
export const WEBHOOK_URL = "https://meetings-api.operai.welld.io/google/calendar/v1/notifications";
export const REQUEST_TIMEOUT_MS = 8_000;
export const TOKEN_TIMEOUT_MS = 10_000;
/** The channel's ttl (seconds): short, so a channel the run could not stop dies by itself. */
export const WATCH_TTL_SECONDS = 600;
/** How long the run waits after the watch, for Google's `sync` message and the `exists` message of the poke. */
export const WATCH_SETTLE_MS = 10_000;
export const MAX_LIST_PAGES = 40;

// The `fields` masks of `googleCalendar.ts`, so the spike proves the masks the adapter sends are accepted.
export const WRITE_FIELDS = "id,etag,updated,status,conferenceData/createRequest/status";
const ATTENDEE_FIELDS = "attendees(email,responseStatus,self,organizer)";
const ITEM_FIELDS = `id,etag,status,updated,summary,start,end,recurrence,recurringEventId,${ATTENDEE_FIELDS}`;
export const LIST_FIELDS = `items(${ITEM_FIELDS}),nextPageToken,nextSyncToken`;
export const TOKEN_ONLY_FIELDS = "nextPageToken,nextSyncToken";
export const GET_FIELDS = `${ITEM_FIELDS},extendedProperties(private)`;
export const WATCH_FIELDS = "id,resourceId,expiration";
export const FREEBUSY_FIELDS = "calendars";

const SCOPE_PREFIX = "https://www.googleapis.com/auth/";

export interface ScopeSpec {
  /** Short name used in file names. */
  readonly short: string;
  readonly scope: string;
  readonly group: "events" | "freebusy";
  readonly preferred: boolean;
}

export const SCOPES: readonly ScopeSpec[] = [
  { short: "events-owned", scope: `${SCOPE_PREFIX}calendar.events.owned`, group: "events", preferred: true },
  { short: "events", scope: `${SCOPE_PREFIX}calendar.events`, group: "events", preferred: false },
  { short: "events-freebusy", scope: `${SCOPE_PREFIX}calendar.events.freebusy`, group: "freebusy", preferred: true },
  { short: "freebusy", scope: `${SCOPE_PREFIX}calendar.freebusy`, group: "freebusy", preferred: false },
];

export const EVENT_METHODS = [
  "events.insert",
  "events.get",
  "events.patch",
  "events.list",
  "events.list(syncToken)",
  "events.list(410)",
  "events.watch",
  "channels.stop",
  "events.delete",
] as const;
export const FREEBUSY_METHODS = ["freebusy.query"] as const;
export const METHODS = [...EVENT_METHODS, ...FREEBUSY_METHODS] as const;
export type Method = (typeof METHODS)[number];

export type Outcome = "pass" | "fail" | "skipped" | "n/a";
export interface Cell {
  readonly method: Method;
  readonly scope: string;
  readonly outcome: Outcome;
  /** A short machine code (`403 insufficientPermissions`), never Google's text. */
  readonly detail: string;
}

/** Keeps a detail to a short machine code: letters, digits and `_ . : -` and spaces only. */
export function safeDetail(value: string): string {
  return value.replace(/[^A-Za-z0-9_.:\- ]/g, "").trim().slice(0, 60);
}

// ─── Configuration and refusals ──────────────────────────────────────────────────────────────────────────────────────────

/** A refusal to run. The message NAMES a variable and never echoes a value. */
export class SpikeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpikeRefusal";
  }
}

export interface SpikeConfig {
  readonly key: ServiceAccountKey;
  readonly testUser: string;
  readonly secondAccount: string;
  readonly dryRun: boolean;
}

const EMAIL_SHAPE = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

const emailVar = (env: Readonly<Record<string, string | undefined>>, name: string): string => {
  const raw = (env[name] ?? "").trim().toLowerCase();
  if (raw === "") throw new SpikeRefusal(`${name} is required`);
  if (!EMAIL_SHAPE.test(raw) || raw.length > 254) throw new SpikeRefusal(`${name} is not an email address`);
  return raw;
};

/**
 * Validates the run's inputs. Pure over `env` and `argv`, so a test drives every refusal. Nothing is returned or thrown that
 * contains a value of `env`: only variable names.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>, argv: readonly string[]): SpikeConfig {
  if (argv.length > 0) throw new SpikeRefusal("this script takes no arguments: every input comes from the environment (see the header)");
  if ((env["NODE_ENV"] ?? "").trim().toLowerCase() === "production") throw new SpikeRefusal("NODE_ENV=production: this spike never runs against production");
  if ((env["RAILWAY_ENVIRONMENT"] ?? "") !== "" || (env["RAILWAY_ENVIRONMENT_NAME"] ?? "") !== "" || (env["RAILWAY_SERVICE_ID"] ?? "") !== "") {
    throw new SpikeRefusal("a Railway environment is present: run the spike from your own machine, never inside a deployed service");
  }

  const rawDry = (env["SPIKE_DRY_RUN"] ?? "").trim().toLowerCase();
  if (!["", "0", "1", "true", "false", "yes", "no"].includes(rawDry)) throw new SpikeRefusal("SPIKE_DRY_RUN must be 1 or 0");
  const dryRun = ["1", "true", "yes"].includes(rawDry);

  const encoded = (env["SPIKE_CALENDAR_SA_KEY_B64"] ?? "").trim();
  if (encoded === "") throw new SpikeRefusal("SPIKE_CALENDAR_SA_KEY_B64 is required");
  const parsed = parseServiceAccountKey(encoded, undefined);
  if (parsed.key === undefined) throw new SpikeRefusal("SPIKE_CALENDAR_SA_KEY_B64 is not the base64 of a service account JSON key");
  const key = parsed.key;
  if (!/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/i.test(key.clientEmail)) {
    throw new SpikeRefusal("SPIKE_CALENDAR_SA_KEY_B64 is not a service account key (client_email)");
  }

  // The AI account (Speech, Vertex) must never be the one that holds calendar delegation, and vice versa.
  const ownEmail = key.clientEmail.trim().toLowerCase();
  const aiNamed = (env["SPIKE_AI_SERVICE_ACCOUNT_EMAIL"] ?? "").trim().toLowerCase();
  if (aiNamed !== "" && aiNamed === ownEmail) throw new SpikeRefusal("the key is the AI service account's (SPIKE_AI_SERVICE_ACCOUNT_EMAIL): use the dedicated calendar account");
  const aiKeyEncoded = (env["MEETINGS_GCP_SERVICE_ACCOUNT_KEY"] ?? "").trim();
  if (aiKeyEncoded !== "") {
    if (aiKeyEncoded === encoded) throw new SpikeRefusal("the key is the AI service account's (MEETINGS_GCP_SERVICE_ACCOUNT_KEY): use the dedicated calendar account");
    const ai = parseServiceAccountKey(aiKeyEncoded, undefined);
    if (ai.key !== undefined && ai.key.clientEmail.trim().toLowerCase() === ownEmail) {
      throw new SpikeRefusal("the key is the AI service account's (MEETINGS_GCP_SERVICE_ACCOUNT_KEY): use the dedicated calendar account");
    }
  }

  const testUser = emailVar(env, "SPIKE_TEST_USER_EMAIL");
  const secondAccount = emailVar(env, "SPIKE_SECOND_ACCOUNT_EMAIL");
  if (testUser === secondAccount) throw new SpikeRefusal("SPIKE_SECOND_ACCOUNT_EMAIL must differ from SPIKE_TEST_USER_EMAIL");
  if (testUser === ownEmail || secondAccount === ownEmail) throw new SpikeRefusal("an account to impersonate is the service account itself");
  if (!dryRun && (env["SPIKE_TEST_USER_IS_DISPOSABLE"] ?? "").trim() !== "yes") {
    throw new SpikeRefusal("SPIKE_TEST_USER_IS_DISPOSABLE=yes is required: the spike writes to the primary calendar of SPIKE_TEST_USER_EMAIL");
  }
  return { key, testUser, secondAccount, dryRun };
}

// ─── The scrubber ────────────────────────────────────────────────────────────────────────────────────────────────────────

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const WORD = /^[A-Za-z_]{1,40}$/;
const DOTTED_WORD = /^[A-Za-z][A-Za-z.]{0,39}$/;

/**
 * The ONLY string values that survive a scrub, by key and shape. A string under any other key, or one that does not match its
 * key's pattern, becomes `[scrubbed]`. An allow-list, not a block-list: a field Google adds tomorrow is scrubbed until someone
 * decides it is safe.
 */
export const SAFE_STRINGS: Readonly<Record<string, RegExp>> = {
  kind: /^[a-z]+#[A-Za-z]+$/,
  status: WORD,
  statusCode: WORD,
  reason: WORD,
  domain: DOTTED_WORD,
  responseStatus: /^(needsAction|declined|tentative|accepted)$/,
  eventType: WORD,
  visibility: WORD,
  transparency: WORD,
  entryPointType: WORD,
  type: WORD,
  state: WORD,
  dateTime: ISO_TIME,
  date: /^\d{4}-\d{2}-\d{2}$/,
  created: ISO_TIME,
  updated: ISO_TIME,
  timeMin: ISO_TIME,
  timeMax: ISO_TIME,
  timeZone: /^[A-Za-z][A-Za-z0-9_+\-/]{0,39}$/,
  expiration: /^\d{1,16}$/,
  colorId: /^\d{1,2}$/,
  // OAuth token errors: `{ "error": "invalid_grant" }`. (Google API errors carry an object under `error`.)
  error: /^[a-z_]{1,40}$/,
};

const PLACEHOLDER = "[scrubbed]";
const EMAIL_ANYWHERE = /[^\s@"'<>,;()]+@[^\s@"'<>,;()]+/;
const SECRET_SHAPES: readonly RegExp[] = [/ya29\./, /\beyJ[A-Za-z0-9_-]{8,}/, /-----BEGIN/, /\bBearer\s+\S/i, /https?:\/\//i, /AIza[0-9A-Za-z_-]{20,}/];
/** Keys whose value is an email address: mapped to a stable placeholder so "organizer = creator" stays visible. */
const EMAIL_KEYS = new Set(["email"]);
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

export interface Scrubber {
  /** Marks `id` as the spike's own test event id: the only identifier kept verbatim. */
  allowId(id: string): void;
  scrub(value: unknown): unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createScrubber(): Scrubber {
  const allowed = new Set<string>();
  const emails = new Map<string, string>();
  const keys = new Map<string, string>();
  const emailPlaceholder = (email: string): string => {
    const k = email.trim().toLowerCase();
    let p = emails.get(k);
    if (p === undefined) {
      p = `person-${emails.size + 1}@example.test`;
      emails.set(k, p);
    }
    return p;
  };
  const keyPlaceholder = (key: string): string => {
    if (SAFE_KEY.test(key)) return key;
    if (key.includes("@")) return emailPlaceholder(key);
    let p = keys.get(key);
    if (p === undefined) {
      p = `scrubbed-key-${keys.size + 1}`;
      keys.set(key, p);
    }
    return p;
  };

  const scrubString = (key: string, value: string): string => {
    if (EMAIL_KEYS.has(key)) return emailPlaceholder(value);
    if (key === "id" && allowed.has(value)) return value;
    const pattern = SAFE_STRINGS[key];
    if (pattern === undefined || !pattern.test(value)) return PLACEHOLDER;
    // Belt and braces: a kept string must still not look like an address or a credential.
    if (EMAIL_ANYWHERE.test(value) || SECRET_SHAPES.some((s) => s.test(value))) return PLACEHOLDER;
    return value;
  };

  const foreignItem = (item: Record<string, unknown>): Record<string, unknown> => {
    // Another event of the test user's calendar: only that it exists and its status survive.
    const status = typeof item["status"] === "string" && WORD.test(item["status"]) ? item["status"] : PLACEHOLDER;
    return { id: PLACEHOLDER, status };
  };

  const walk = (value: unknown, key: string): unknown => {
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string") return scrubString(key, value);
    if (Array.isArray(value)) {
      if (key === "busy") return value.map(() => ({ start: "1970-01-01T00:00:00Z", end: "1970-01-01T00:00:00Z" }));
      return value.map((element) => {
        if (key === "items" && isRecord(element) && typeof element["id"] === "string" && !allowed.has(element["id"])) return foreignItem(element);
        return walk(element, key);
      });
    }
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        // Under `extendedProperties.private` the keys are the application's own; only their VALUES are unknown.
        out[keyPlaceholder(k)] = walk(v, k);
      }
      return out;
    }
    return PLACEHOLDER;
  };

  return {
    allowId: (id) => void allowed.add(id),
    scrub: (value) => walk(value, ""),
  };
}

/** One-shot convenience for tests and callers that need no shared placeholders. */
export function scrubValue(value: unknown, testEventId?: string): unknown {
  const s = createScrubber();
  if (testEventId !== undefined) s.allowId(testEventId);
  return s.scrub(value);
}

/** Header NAMES only (lower case, a closed shape), sorted. A header value is never kept. */
export function scrubHeaderNames(names: Iterable<string>): string[] {
  return [...new Set([...names].map((n) => n.toLowerCase()).filter((n) => /^[a-z0-9-]{1,50}$/.test(n)))].sort();
}

/**
 * Reasons a serialized recording must NOT be written: a known secret or personal value still inside it, or any shape of one.
 * Names the reasons, never the matching text.
 */
export function findLeaks(serialized: string, secrets: Iterable<string>): string[] {
  const reasons: string[] = [];
  const lower = serialized.toLowerCase();
  for (const secret of secrets) {
    if (secret.length >= 4 && lower.includes(secret.toLowerCase())) reasons.push("a known secret or address is still present");
  }
  const emails = serialized.match(/[^\s@"'<>,;()\\]+@[^\s@"'<>,;()\\]+/g) ?? [];
  if (emails.some((e) => !/^person-\d+@example\.test$/.test(e))) reasons.push("an email address other than a placeholder");
  if (/ya29\./.test(serialized)) reasons.push("an OAuth access token shape");
  if (/\beyJ[A-Za-z0-9_-]{8,}/.test(serialized)) reasons.push("a JWT shape");
  if (/-----BEGIN/.test(serialized)) reasons.push("a PEM block");
  if (/https?:\/\//i.test(serialized)) reasons.push("a URL");
  if (/\bBearer\s+\S/i.test(serialized)) reasons.push("a bearer credential");
  return [...new Set(reasons)];
}

// ─── Matrix ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const scopeLabel = (spec: ScopeSpec): string => spec.scope.slice(SCOPE_PREFIX.length);

function cellText(cell: Cell | undefined): string {
  if (cell === undefined) return "-";
  switch (cell.outcome) {
    case "pass":
      return "pass";
    case "fail":
      return cell.detail === "" ? "FAIL" : `FAIL ${cell.detail}`;
    case "skipped":
      return cell.detail === "" ? "skipped" : `skipped (${cell.detail})`;
    default:
      return "-";
  }
}

/** The method x scope matrix as a markdown table. A cell outside the scope's group is `-` (not run). */
export function renderMatrix(cells: readonly Cell[], scopes: readonly ScopeSpec[] = SCOPES): string {
  const find = (method: Method, scope: string) => cells.find((c) => c.method === method && c.scope === scope);
  const lines = [`| method | ${scopes.map(scopeLabel).join(" | ")} |`, `|---|${scopes.map(() => "---").join("|")}|`];
  for (const method of METHODS) lines.push(`| ${method} | ${scopes.map((s) => cellText(find(method, s.short))).join(" | ")} |`);
  return lines.join("\n");
}

export interface PairChoice {
  readonly events: ScopeSpec | null;
  readonly freebusy: ScopeSpec | null;
}

/** The plan's rule: the preferred scope of a group if every method of the group passed under it, else the fallback, else none. */
export function choosePair(cells: readonly Cell[], scopes: readonly ScopeSpec[] = SCOPES): PairChoice {
  const pick = (group: ScopeSpec["group"], methods: readonly Method[]): ScopeSpec | null => {
    const ordered = [...scopes.filter((s) => s.group === group)].sort((a, b) => Number(b.preferred) - Number(a.preferred));
    return ordered.find((s) => methods.every((m) => cells.find((c) => c.method === m && c.scope === s.short)?.outcome === "pass")) ?? null;
  };
  return { events: pick("events", EVENT_METHODS), freebusy: pick("freebusy", FREEBUSY_METHODS) };
}

export interface CleanupResult {
  readonly scope: string;
  /** The spike's own event id when it could not be deleted, else null. */
  readonly eventLeft: string | null;
  readonly channelLeft: boolean;
}

export interface SpikeReport {
  readonly cells: readonly Cell[];
  readonly notes: readonly string[];
  readonly cleanup: readonly CleanupResult[];
}

export function renderReport(report: SpikeReport, scopes: readonly ScopeSpec[] = SCOPES): string {
  const pair = choosePair(report.cells, scopes);
  const name = (s: ScopeSpec | null, what: string) =>
    s === null ? `${what}: NO scope of the table passes every method (read the matrix; do not default)` : `${what}: ${scopeLabel(s)} (${s.preferred ? "preferred" : "FALLBACK"})`;
  const lines = [
    "# Google Calendar spike (T1)",
    "",
    renderMatrix(report.cells, scopes),
    "",
    "## Suggested scope pair",
    "",
    `- ${name(pair.events, "events")}`,
    `- ${name(pair.freebusy, "free/busy")}`,
  ];
  if (report.notes.length > 0) lines.push("", "## Notes", "", ...report.notes.map((n) => `- ${n}`));
  const left = report.cleanup.filter((c) => c.eventLeft !== null || c.channelLeft);
  lines.push("", "## Cleanup", "");
  if (left.length === 0) lines.push("- every test event deleted and every channel stopped");
  for (const c of left) {
    if (c.eventLeft !== null) lines.push(`- NOT REMOVED (${c.scope}): event id ${c.eventLeft} in the test user's primary calendar; delete it by hand`);
    if (c.channelLeft) lines.push(`- NOT STOPPED (${c.scope}): a watch channel; it expires by itself after its ${WATCH_TTL_SECONDS / 60}-minute ttl`);
  }
  return lines.join("\n");
}

// ─── Dependencies (everything with an effect is injected, so the test drives the run offline) ───────────────────────────

/** A token failure with a short machine code only (`invalid_scope`, `unauthorized_client`, `http_400`, `network`). */
export class TokenFailure extends Error {
  constructor(readonly code: string) {
    super(`token exchange failed: ${code}`);
    this.name = "TokenFailure";
  }
}

export interface TokenSource {
  /** An access token for exactly `scope`, as `subject`. Throws `TokenFailure`. */
  mint(scope: string, subject: string): Promise<string>;
}

/** The real source: google-auth-library JWT, one client per call, no retry, 10 s. The key never leaves this closure. */
export function createJwtTokenSource(key: ServiceAccountKey, fetchImpl?: typeof fetch): TokenSource {
  return {
    async mint(scope, subject) {
      const transporter = new gaxios.Gaxios({
        timeout: TOKEN_TIMEOUT_MS,
        retry: false,
        retryConfig: { retry: 0 },
        ...(fetchImpl !== undefined ? { fetchImplementation: fetchImpl } : {}),
      });
      const jwt = new JWT({ email: key.clientEmail, key: key.privateKey, scopes: [scope], subject, transporter });
      try {
        const token = (await jwt.getAccessToken()).token;
        if (!token) throw new TokenFailure("no_token");
        return token;
      } catch (error) {
        if (error instanceof TokenFailure) throw error;
        throw new TokenFailure(tokenErrorCode(error));
      }
    },
  };
}

/** The OAuth `error` code of a failed exchange, or an HTTP / network marker. Never the description (it can name the subject). */
export function tokenErrorCode(error: unknown): string {
  const e = (typeof error === "object" && error !== null ? error : {}) as { response?: { status?: unknown; data?: unknown }; status?: unknown };
  const data = e.response?.data;
  const oauth = isRecord(data) ? data["error"] : undefined;
  if (typeof oauth === "string" && /^[a-z_]{1,40}$/.test(oauth)) return oauth;
  const status = typeof e.response?.status === "number" ? e.response.status : typeof e.status === "number" ? e.status : undefined;
  return status !== undefined ? `http_${status}` : "network";
}

export interface Recorder {
  allowId(id: string): void;
  addSecret(secret: string): void;
  /** Scrubs `entry` NOW (the raw body is not kept) and stores it under `name`. */
  record(name: string, entry: { scope: string; call: string; method: string; path: string; status: number; headerNames: Iterable<string>; body: unknown }): void;
  /** The files to write, after the leak check; throws `ScrubberLeak` before anything is returned when a file fails it. */
  files(extra?: Readonly<Record<string, string>>): Map<string, string>;
}

export class ScrubberLeak extends Error {
  constructor(readonly file: string, readonly reasons: readonly string[]) {
    super(`scrubbed recording ${file} failed the leak check: ${reasons.join("; ")}`);
    this.name = "ScrubberLeak";
  }
}

export function createRecorder(seedSecrets: Iterable<string> = []): Recorder {
  const scrubber = createScrubber();
  const secrets = new Set<string>(seedSecrets);
  const entries = new Map<string, string>();
  return {
    allowId: (id) => scrubber.allowId(id),
    addSecret: (s) => void secrets.add(s),
    record(name, entry) {
      const doc = {
        scope: entry.scope,
        call: entry.call,
        request: { method: entry.method, path: entry.path },
        response: { status: entry.status, headers: scrubHeaderNames(entry.headerNames), body: scrubber.scrub(entry.body) ?? null },
      };
      entries.set(`${name.replace(/[^A-Za-z0-9._-]/g, "-")}.json`, `${JSON.stringify(doc, null, 2)}\n`);
    },
    files(extra = {}) {
      const out = new Map<string, string>(entries);
      for (const [file, text] of Object.entries(extra)) out.set(file, text);
      for (const [file, text] of out) {
        const reasons = findLeaks(text, secrets);
        if (reasons.length > 0) throw new ScrubberLeak(file, reasons);
      }
      return out;
    },
  };
}

export interface Deps {
  readonly fetch: typeof fetch;
  readonly tokens: TokenSource;
  readonly recorder: Recorder;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** Progress line (stderr). Carries no identifier. */
  readonly log: (line: string) => void;
  readonly isAborted: () => boolean;
  readonly newEventId: () => string;
  readonly newUuid: () => string;
  readonly newSecret: () => string;
  readonly settleMs: number;
}

const BASE32HEX = "0123456789abcdefghijklmnopqrstuv";
export const newEventId = (): string => `opspk${[...randomBytes(20)].map((b) => BASE32HEX[b % 32]).join("")}`;

export function defaultDeps(config: SpikeConfig, recorder: Recorder, isAborted: () => boolean): Deps {
  return {
    fetch: ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args)) as typeof fetch,
    tokens: createJwtTokenSource(config.key),
    recorder,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => process.stderr.write(`${line}\n`),
    isAborted,
    newEventId,
    newUuid: randomUUID,
    newSecret: () => randomBytes(24).toString("hex"),
    settleMs: WATCH_SETTLE_MS,
  };
}

// ─── One API call ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Reply {
  /** 0 when no HTTP answer arrived. */
  readonly status: number;
  readonly body: unknown;
  readonly failure: "network" | "timeout" | null;
}

const isOk = (r: Reply): boolean => r.status >= 200 && r.status < 300;

interface CallSpec {
  readonly label: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  /** The path with ids replaced (`/calendars/primary/events/{eventId}`), what is recorded. */
  readonly template: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** false: do not record (cleanup calls). */
  readonly record?: boolean;
}

async function call(deps: Deps, spec: ScopeSpec, token: string, c: CallSpec): Promise<Reply> {
  const url = new URL(`${CALENDAR_API_BASE}${c.path}`);
  for (const [k, v] of Object.entries(c.query ?? {})) url.searchParams.set(k, v);
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let status = 0;
  let body: unknown;
  let headerNames: string[] = [];
  let failure: Reply["failure"] = null;
  try {
    const response = await deps.fetch(url, {
      method: c.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(c.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...c.headers,
      },
      ...(c.body !== undefined ? { body: JSON.stringify(c.body) } : {}),
      signal,
      redirect: "error",
    });
    status = response.status;
    headerNames = [...response.headers.keys()];
    const text = await response.text();
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
  } catch {
    failure = signal.aborted ? "timeout" : "network";
  }
  if (c.record !== false) {
    deps.recorder.record(`${spec.short}.${c.label}`, {
      scope: scopeLabel(spec),
      call: c.label,
      method: c.method,
      path: c.template,
      status,
      headerNames,
      body: failure !== null ? { error: failure } : (body ?? null),
    });
  }
  return { status, body, failure };
}

/** `domain.reason` of a Google error body (short machine codes only), else the `error.status` word, else undefined. */
export function errorReason(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body["error"])) return undefined;
  const error = body["error"];
  const first = Array.isArray(error["errors"]) ? error["errors"][0] : undefined;
  if (isRecord(first) && typeof first["reason"] === "string" && /^[A-Za-z]{1,40}$/.test(first["reason"])) {
    const domain = typeof first["domain"] === "string" && /^[A-Za-z]{1,20}$/.test(first["domain"]) ? first["domain"] : undefined;
    return domain !== undefined && domain !== "global" ? `${domain}.${first["reason"]}` : first["reason"];
  }
  return typeof error["status"] === "string" && /^[A-Z_]{1,40}$/.test(error["status"]) ? error["status"] : undefined;
}

const failDetail = (r: Reply): string => safeDetail(r.failure ?? `${r.status}${errorReason(r.body) !== undefined ? ` ${errorReason(r.body)}` : ""}`);

// ─── The runs ────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Sink {
  readonly cells: Cell[];
  readonly notes: string[];
  readonly cleanup: CleanupResult[];
}

interface StepResult {
  readonly outcome: "pass" | "fail" | "skipped";
  readonly detail?: string;
}

const eventPath = (id: string) => `/calendars/primary/events/${encodeURIComponent(id)}`;
const EVENT_TEMPLATE = "/calendars/primary/events/{eventId}";

interface EventsState {
  eventId: string;
  /** An insert was attempted: the event may exist even when the answer was lost. */
  attempted: boolean;
  deleted: boolean;
  etag: string | undefined;
  channel: { id: string; resourceId: string | undefined } | undefined;
  stopped: boolean;
}

async function runEventsScope(deps: Deps, cfg: SpikeConfig, spec: ScopeSpec, sink: Sink): Promise<void> {
  const done = new Map<Method, Cell>();
  const put = (method: Method, outcome: Outcome, detail = "") => {
    done.set(method, { method, scope: spec.short, outcome, detail: safeDetail(detail) });
    deps.log(`[spike] ${spec.short} ${method}: ${outcome}${outcome === "fail" && detail !== "" ? ` ${safeDetail(detail)}` : ""}`);
  };
  const fillRest = (outcome: Outcome, detail: string) => {
    for (const m of EVENT_METHODS) if (!done.has(m)) put(m, outcome, detail);
  };
  const flush = () => sink.cells.push(...EVENT_METHODS.map((m) => done.get(m) as Cell));

  let token: string;
  try {
    token = await deps.tokens.mint(spec.scope, cfg.testUser);
    deps.recorder.addSecret(token);
  } catch (error) {
    fillRest("fail", `token ${error instanceof TokenFailure ? error.code : "error"}`);
    flush();
    return;
  }

  const st: EventsState = { eventId: deps.newEventId(), attempted: false, deleted: false, etag: undefined, channel: undefined, stopped: false };
  deps.recorder.allowId(st.eventId);
  const startMs = Math.ceil((deps.now() + 48 * 3_600_000) / 3_600_000) * 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const tag = deps.newUuid().slice(0, 8);
  const channelToken = deps.newSecret();
  deps.recorder.addSecret(channelToken);
  let syncToken: string | undefined;

  const step = async (method: Method, fn: () => Promise<StepResult>) => {
    if (deps.isAborted()) return put(method, "skipped", "aborted");
    try {
      const r = await fn();
      put(method, r.outcome, r.detail ?? "");
    } catch (error) {
      put(method, "fail", `exception ${error instanceof Error ? error.name : "error"}`);
    }
  };
  const api = (c: CallSpec) => call(deps, spec, token, c);
  const failed = (r: Reply): StepResult => ({ outcome: "fail", detail: failDetail(r) });

  try {
    await step("events.insert", async () => {
      st.attempted = true;
      const r = await api({
        label: "events.insert",
        method: "POST",
        path: "/calendars/primary/events",
        template: "/calendars/primary/events",
        query: { sendUpdates: "none", conferenceDataVersion: "1", fields: WRITE_FIELDS },
        body: {
          id: st.eventId,
          summary: `[operai-spike-T1] ${tag}`,
          description: "Created by meetings-api/scripts/spike-google-calendar.ts. Safe to delete.",
          start: { dateTime: iso(startMs), timeZone: "UTC" },
          end: { dateTime: iso(startMs + 30 * 60_000), timeZone: "UTC" },
          transparency: "transparent",
          extendedProperties: { private: { operaiRequestId: deps.newUuid(), operaiMeetingId: deps.newUuid() } },
          conferenceData: { createRequest: { requestId: deps.newUuid(), conferenceSolutionKey: { type: "hangoutsMeet" } } },
        },
      });
      if (!isOk(r)) return failed(r);
      const b = isRecord(r.body) ? r.body : {};
      if (b["id"] !== st.eventId) return { outcome: "fail", detail: "unexpected_id" };
      st.etag = typeof b["etag"] === "string" ? b["etag"] : undefined;
      const create = isRecord(b["conferenceData"]) && isRecord(b["conferenceData"]["createRequest"]) ? b["conferenceData"]["createRequest"] : undefined;
      const code = isRecord(create) && isRecord(create["status"]) && typeof create["status"]["statusCode"] === "string" ? create["status"]["statusCode"] : undefined;
      sink.notes.push(`${scopeLabel(spec)}: Meet createRequest status on insert: ${code !== undefined && WORD.test(code) ? code : "absent"} (R12)`);
      return { outcome: "pass" };
    });

    await step("events.get", async () => {
      if (done.get("events.insert")?.outcome !== "pass") return { outcome: "skipped", detail: "no event" };
      const r = await api({ label: "events.get", method: "GET", path: eventPath(st.eventId), template: EVENT_TEMPLATE, query: { fields: GET_FIELDS } });
      if (!isOk(r)) return failed(r);
      if (!isRecord(r.body) || r.body["id"] !== st.eventId) return { outcome: "fail", detail: "unexpected_id" };
      // Google may rewrite the event right after the insert (the Meet attaching), which changes its etag: the patch below must
      // carry the CURRENT etag, or a 412 would read as a scope failure. Whether it changed is itself a finding (R12).
      const fresh = typeof r.body["etag"] === "string" ? r.body["etag"] : undefined;
      if (fresh !== undefined) {
        sink.notes.push(`${scopeLabel(spec)}: etag changed between insert and get: ${st.etag !== undefined && fresh !== st.etag ? "yes" : "no"}`);
        st.etag = fresh;
      }
      // The unmasked event, recorded once for T60 (conference data shape); only counts reach the notes.
      const full = await api({ label: "events.get-full", method: "GET", path: eventPath(st.eventId), template: EVENT_TEMPLATE });
      if (isOk(full) && isRecord(full.body)) {
        const conf = full.body["conferenceData"];
        const entries = isRecord(conf) && Array.isArray(conf["entryPoints"]) ? conf["entryPoints"].length : 0;
        sink.notes.push(`${scopeLabel(spec)}: unmasked get: conferenceData ${isRecord(conf) ? "present" : "absent"}, ${entries} entry point(s)`);
      }
      return { outcome: "pass" };
    });

    await step("events.list", async () => {
      let pageToken: string | undefined;
      for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
        const r = await api({
          label: `events.list-page${Math.min(page, 3)}`,
          method: "GET",
          path: "/calendars/primary/events",
          template: "/calendars/primary/events",
          query: { maxResults: "250", fields: TOKEN_ONLY_FIELDS, ...(pageToken !== undefined ? { pageToken } : {}) },
          record: page <= 3,
        });
        if (!isOk(r)) return failed(r);
        const b = isRecord(r.body) ? r.body : {};
        if (typeof b["nextSyncToken"] === "string" && b["nextSyncToken"] !== "") {
          syncToken = b["nextSyncToken"];
          deps.recorder.addSecret(syncToken);
          return { outcome: "pass" };
        }
        if (typeof b["nextPageToken"] !== "string" || b["nextPageToken"] === "") return { outcome: "fail", detail: "no_sync_token" };
        pageToken = b["nextPageToken"];
        deps.recorder.addSecret(pageToken);
      }
      return { outcome: "fail", detail: "page_cap" };
    });

    await step("events.patch", async () => {
      if (done.get("events.insert")?.outcome !== "pass") return { outcome: "skipped", detail: "no event" };
      const r = await api({
        label: "events.patch",
        method: "PATCH",
        path: eventPath(st.eventId),
        template: EVENT_TEMPLATE,
        query: { sendUpdates: "none", conferenceDataVersion: "1", fields: WRITE_FIELDS },
        ...(st.etag !== undefined ? { headers: { "If-Match": st.etag } } : {}),
        body: { summary: `[operai-spike-T1] ${tag} patched`, description: "Patched by the spike. Safe to delete." },
      });
      if (!isOk(r)) return failed(r);
      if (isRecord(r.body) && typeof r.body["etag"] === "string") st.etag = r.body["etag"];
      return { outcome: "pass" };
    });

    await step("events.list(syncToken)", async () => {
      if (syncToken === undefined) return { outcome: "skipped", detail: "no sync token" };
      let pageToken: string | undefined;
      let sawOurs = false;
      for (let page = 1; page <= 5; page += 1) {
        const r = await api({
          label: `events.list-sync-page${page}`,
          method: "GET",
          path: "/calendars/primary/events",
          template: "/calendars/primary/events",
          query: { maxResults: "250", syncToken, fields: LIST_FIELDS, ...(pageToken !== undefined ? { pageToken } : {}) },
        });
        if (!isOk(r)) return failed(r);
        const b = isRecord(r.body) ? r.body : {};
        if (Array.isArray(b["items"]) && b["items"].some((i) => isRecord(i) && i["id"] === st.eventId)) sawOurs = true;
        if (typeof b["nextPageToken"] !== "string" || b["nextPageToken"] === "") break;
        pageToken = b["nextPageToken"];
        deps.recorder.addSecret(pageToken);
      }
      if (done.get("events.patch")?.outcome === "pass" && !sawOurs) return { outcome: "fail", detail: "patched event not in delta" };
      return { outcome: "pass" };
    });

    await step("events.list(410)", async () => {
      const r = await api({
        label: "events.list-410",
        method: "GET",
        path: "/calendars/primary/events",
        template: "/calendars/primary/events",
        query: { maxResults: "250", syncToken: "spike-invalid-sync-token", fields: LIST_FIELDS },
      });
      if (r.status === 410) return { outcome: "pass", detail: "410 as expected" };
      return r.failure !== null || r.status === 0 ? failed(r) : { outcome: "fail", detail: `expected 410 got ${r.status}` };
    });

    await step("events.watch", async () => {
      const id = deps.newUuid();
      st.channel = { id, resourceId: undefined };
      const r = await api({
        label: "events.watch",
        method: "POST",
        path: "/calendars/primary/events/watch",
        template: "/calendars/primary/events/watch",
        query: { fields: WATCH_FIELDS },
        body: { id, type: "web_hook", address: WEBHOOK_URL, token: channelToken, params: { ttl: String(WATCH_TTL_SECONDS) } },
      });
      if (!isOk(r)) {
        if (errorReason(r.body)?.includes("webhookUrlUnauthorized")) {
          sink.notes.push(`${scopeLabel(spec)}: Google refused the webhook host (push.webhookUrlUnauthorized): R2, owner-steps § 4 (domain verification), then re-run the watch part`);
        }
        return failed(r);
      }
      const b = isRecord(r.body) ? r.body : {};
      if (typeof b["resourceId"] !== "string" || b["id"] !== id) return { outcome: "fail", detail: "unexpected_channel" };
      st.channel = { id, resourceId: b["resourceId"] };
      sink.notes.push(`${scopeLabel(spec)}: channel registered at ${new Date(deps.now()).toISOString()} on the notifications URL; Google sends a \`sync\` message at once and an \`exists\` message after the next change`);
      // The poke: one change after the registration, so an `exists` message is due at the host.
      const poke = await call(deps, spec, token, {
        label: "events.watch-poke",
        method: "PATCH",
        path: eventPath(st.eventId),
        template: EVENT_TEMPLATE,
        query: { sendUpdates: "none", fields: WRITE_FIELDS },
        body: { description: "Touched by the spike to provoke one push message. Safe to delete." },
      });
      sink.notes.push(`${scopeLabel(spec)}: poke after watch ${isOk(poke) ? "sent" : "NOT sent"}; waited ${Math.round(deps.settleMs / 1000)} s for the push`);
      await deps.sleep(deps.settleMs);
      return { outcome: "pass" };
    });

    await step("channels.stop", async () => {
      const ch = st.channel;
      if (ch === undefined || ch.resourceId === undefined) return { outcome: "skipped", detail: "no channel" };
      const r = await api({ label: "channels.stop", method: "POST", path: "/channels/stop", template: "/channels/stop", body: { id: ch.id, resourceId: ch.resourceId } });
      if (!isOk(r)) return failed(r);
      st.stopped = true;
      return { outcome: "pass" };
    });

    await step("events.delete", async () => {
      if (!st.attempted) return { outcome: "skipped", detail: "no event" };
      const r = await api({ label: "events.delete", method: "DELETE", path: eventPath(st.eventId), template: EVENT_TEMPLATE, query: { sendUpdates: "none" } });
      if (!isOk(r)) return failed(r);
      st.deleted = true;
      return { outcome: "pass" };
    });
  } catch (error) {
    // `step` catches per step; this guards the glue between steps. Nothing from the error text is kept.
    fillRest("fail", `exception ${error instanceof Error ? error.name : "error"}`);
  } finally {
    fillRest("skipped", deps.isAborted() ? "aborted" : "not run");
    flush();
    sink.cleanup.push(await cleanupScope(deps, cfg, spec, st));
  }
}

/**
 * Removes what the scope's run created: the channel first (so the delete sends no push), then the event. A 404 / 410 is success
 * (already gone). When this scope's own token cannot do it, the broadest events scope of the table is tried, which is why the
 * runbook grants the fallback pair for the spike. Never throws.
 */
async function cleanupScope(deps: Deps, cfg: SpikeConfig, spec: ScopeSpec, st: EventsState): Promise<CleanupResult> {
  const needsChannel = st.channel !== undefined && !st.stopped;
  const needsEvent = st.attempted && !st.deleted;
  if (!needsChannel && !needsEvent) return { scope: spec.short, eventLeft: null, channelLeft: false };
  // A channel whose registration answer was lost has no resource id: it cannot be stopped, only left to expire.
  if (!needsEvent && st.channel?.resourceId === undefined) return { scope: spec.short, eventLeft: null, channelLeft: true };
  deps.log(`[spike] ${spec.short} cleanup`);
  const candidates = [spec, ...SCOPES.filter((s) => s.group === "events" && !s.preferred && s.short !== spec.short)];
  let eventLeft = needsEvent;
  let channelLeft = needsChannel;
  for (const candidate of candidates) {
    if (!eventLeft && !channelLeft) break;
    let token: string;
    try {
      token = await deps.tokens.mint(candidate.scope, cfg.testUser);
      deps.recorder.addSecret(token);
    } catch {
      continue;
    }
    try {
      if (channelLeft && st.channel?.resourceId !== undefined) {
        const r = await call(deps, candidate, token, {
          label: "cleanup.channels.stop",
          method: "POST",
          path: "/channels/stop",
          template: "/channels/stop",
          body: { id: st.channel.id, resourceId: st.channel.resourceId },
          record: false,
        });
        if (isOk(r) || r.status === 404) channelLeft = false;
      }
      if (eventLeft) {
        const r = await call(deps, candidate, token, {
          label: "cleanup.events.delete",
          method: "DELETE",
          path: eventPath(st.eventId),
          template: EVENT_TEMPLATE,
          query: { sendUpdates: "none" },
          record: false,
        });
        if (isOk(r) || r.status === 404 || r.status === 410) eventLeft = false;
      }
    } catch {
      // keep trying the next candidate
    }
  }
  return { scope: spec.short, eventLeft: eventLeft ? st.eventId : null, channelLeft };
}

async function runFreeBusyScope(deps: Deps, cfg: SpikeConfig, spec: ScopeSpec, sink: Sink): Promise<void> {
  const method: Method = "freebusy.query";
  const push = (outcome: Outcome, detail = "") => {
    sink.cells.push({ method, scope: spec.short, outcome, detail: safeDetail(detail) });
    deps.log(`[spike] ${spec.short} ${method}: ${outcome}${outcome === "fail" && detail !== "" ? ` ${safeDetail(detail)}` : ""}`);
  };
  if (deps.isAborted()) return push("skipped", "aborted");
  let token: string;
  try {
    token = await deps.tokens.mint(spec.scope, cfg.testUser);
    deps.recorder.addSecret(token);
  } catch (error) {
    return push("fail", `token ${error instanceof TokenFailure ? error.code : "error"}`);
  }
  try {
    const from = Math.ceil((deps.now() + 24 * 3_600_000) / 3_600_000) * 3_600_000;
    const r = await call(deps, spec, token, {
      label: "freebusy.query",
      method: "POST",
      path: "/freeBusy",
      template: "/freeBusy",
      query: { fields: FREEBUSY_FIELDS },
      body: { timeMin: new Date(from).toISOString(), timeMax: new Date(from + 24 * 3_600_000).toISOString(), items: [{ id: cfg.secondAccount }] },
    });
    if (!isOk(r)) return push("fail", failDetail(r));
    const calendars = isRecord(r.body) && isRecord(r.body["calendars"]) ? r.body["calendars"] : undefined;
    const entry = calendars === undefined ? undefined : Object.entries(calendars).find(([k]) => k.toLowerCase() === cfg.secondAccount)?.[1];
    if (!isRecord(entry)) return push("fail", "no calendar in answer");
    if (Array.isArray(entry["errors"]) && entry["errors"].length > 0) {
      const first = entry["errors"][0];
      const reason = isRecord(first) && typeof first["reason"] === "string" && /^[A-Za-z]{1,40}$/.test(first["reason"]) ? first["reason"] : "unknown";
      return push("fail", `calendar ${reason}`);
    }
    push("pass");
  } catch (error) {
    push("fail", `exception ${error instanceof Error ? error.name : "error"}`);
  }
}

/** Runs the whole matrix. Cleanup runs per scope, also on failure; the report always has one cell per method and scope. */
export async function runSpike(deps: Deps, cfg: SpikeConfig): Promise<SpikeReport> {
  const sink: Sink = { cells: [], notes: [], cleanup: [] };
  for (const spec of SCOPES) {
    if (spec.group === "events") await runEventsScope(deps, cfg, spec, sink);
    else await runFreeBusyScope(deps, cfg, spec, sink);
  }
  // Cells outside a scope's group were never run.
  for (const spec of SCOPES) {
    const group: readonly Method[] = spec.group === "events" ? FREEBUSY_METHODS : EVENT_METHODS;
    for (const method of group) sink.cells.push({ method, scope: spec.short, outcome: "n/a", detail: "" });
  }
  return { cells: sink.cells, notes: sink.notes, cleanup: sink.cleanup };
}

// ─── Entry point ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const RECORDED_DIR = join(import.meta.dir, "..", "test-fixtures", "google-calendar", "recorded");

export function describePlan(): string {
  return [
    "dry run: inputs accepted, NO token minted and NO request sent. The real run would, as the test user:",
    ...SCOPES.map((s) => `  - ${scopeLabel(s)}: ${(s.group === "events" ? EVENT_METHODS : FREEBUSY_METHODS).join(", ")}`),
    `  - register a watch channel on ${WEBHOOK_URL} (ttl ${WATCH_TTL_SECONDS} s) and stop it again`,
    "  - delete the test event and stop every channel before exiting, also on failure or Ctrl-C",
  ].join("\n");
}

export interface MainIo {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** Writes the recordings; defaults to the repository folder. */
  readonly writeFiles?: (files: Map<string, string>) => Promise<void>;
  readonly deps?: (config: SpikeConfig, recorder: Recorder, isAborted: () => boolean) => Deps;
}

async function writeToRecordedDir(files: Map<string, string>): Promise<void> {
  await mkdir(RECORDED_DIR, { recursive: true });
  for (const [name, text] of files) await writeFile(join(RECORDED_DIR, name), text, { encoding: "utf8", mode: 0o644 });
}

/** Returns the process exit code. Never prints a key, a token, an address or an error message of a library. */
export async function main(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, io: MainIo): Promise<number> {
  let config: SpikeConfig;
  try {
    config = loadConfig(env, argv);
  } catch (error) {
    io.err(`REFUSED: ${error instanceof SpikeRefusal ? error.message : "invalid input"}\n`);
    return 1;
  }
  if (config.dryRun) {
    io.out(`${describePlan()}\n`);
    return 0;
  }

  let aborted = false;
  const onSignal = () => {
    if (aborted) process.exit(130);
    aborted = true;
    io.err("[spike] interrupted: finishing the current call, then cleaning up (press again to quit at once)\n");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const recorder = createRecorder([config.testUser, config.secondAccount, config.key.clientEmail]);
  const deps = (io.deps ?? defaultDeps)(config, recorder, () => aborted);
  let report: SpikeReport;
  try {
    report = await runSpike(deps, config);
  } catch (error) {
    io.err(`FAILED: ${error instanceof Error ? error.name : "error"} (cleanup already ran; recordings were not written)\n`);
    return 1;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  const text = renderReport(report);
  io.out(`${text}\n`);
  try {
    const files = recorder.files({ "matrix.md": `${text}\n` });
    await (io.writeFiles ?? writeToRecordedDir)(files);
    io.err(`[spike] ${files.size} scrubbed file(s) written under test-fixtures/google-calendar/recorded/: review them before committing\n`);
  } catch (error) {
    io.err(`NOT WRITTEN: ${error instanceof ScrubberLeak ? error.message : "could not write the recordings"}\n`);
    return 1;
  }
  if (report.cleanup.some((c) => c.eventLeft !== null || c.channelLeft)) return 3;
  return report.cells.some((c) => c.outcome === "fail" || c.outcome === "skipped") ? 2 : 0;
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2), process.env, {
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
  });
  process.exit(code);
}

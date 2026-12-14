import { z } from "zod";
import { checkEuResidency, isAwsS3Endpoint } from "./s3Residency";
import {
  GCP_PROJECT_ID_PATTERN,
  GCS_BUCKET_NAME_PATTERN,
  checkNoVertexBaseUrlOverride,
  checkSpeechLocation,
  checkVertexLocation,
  checkVertexModelId,
  parseServiceAccountKey,
} from "./residency";

// ─── Schema ──────────────────────────────────────────────────────────────────
//
// The full environment of specs/20261104-meetings (plan.md § Environment), validated
// at import. A misconfiguration exits 1 naming the VARIABLE, never its value
// (AC-4.9: the output is read by operators and log aggregators, and half of
// these values are secrets). Hence every custom message below is value-free and
// enums carry an explicit `errorMap`: zod's default enum message quotes the
// received value.
//
// Unlike crm-api there is no "optional group" for storage: a meetings service
// without audio storage is meaningless, so MEETINGS_S3_* is required.

const NOTIFY_KEYS = ["NOTIFY_INTERNAL_URL", "SERVICE_CLIENT_ID", "SERVICE_CLIENT_SECRET"] as const;
// plan.md § Amendment 2026-11-05 G-7: all six with MEETINGS_AI_PROVIDER=real; optional (and validated
// when set) with the fake, so the local dev path needs no Google project.
const REAL_PROVIDER_KEYS = [
  "MEETINGS_SPEECH_LOCATION",
  "MEETINGS_VERTEX_LOCATION",
  "MEETINGS_VERTEX_MODEL_ID",
  "MEETINGS_GCP_PROJECT_ID",
  "MEETINGS_GCP_SERVICE_ACCOUNT_KEY",
  "MEETINGS_GCS_TRANSIENT_BUCKET",
] as const;
const PRODUCTION_REQUIRED_KEYS = [...NOTIFY_KEYS, "CRM_API_URL", "HOURS_API_URL"] as const;

/** Where hours-api listens on a developer's machine (the default of `HOURS_API_URL` outside production). */
const LOCAL_HOURS_API_URL = "http://localhost:8090";

// ─── Calendar group (specs/20261126-meeting-scheduling, plan § Google client and § Public webhook) ───────────────────
// The only scopes the service may ever ask Google for: plan § Google client, "Scopes, minimal, per call". The first two are
// the preferred ones as the plan wrote them; all four stay accepted. The default pair is the one the spike passed (T1/T60, plan § Risks,
// "Spike outcome, 2026-12-08"): `calendar.events` (the `.owned` scope answers 412 to a conditional patch) and `calendar.events.freebusy`.
export const CALENDAR_EVENT_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events.owned",
  "https://www.googleapis.com/auth/calendar.events",
] as const;
export const CALENDAR_FREEBUSY_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events.freebusy",
  "https://www.googleapis.com/auth/calendar.freebusy",
] as const;
export const CALENDAR_SCOPE_TABLE: readonly string[] = [...CALENDAR_EVENT_SCOPES, ...CALENDAR_FREEBUSY_SCOPES];
export const DEFAULT_CALENDAR_SCOPES: readonly string[] = [CALENDAR_EVENT_SCOPES[1], CALENDAR_FREEBUSY_SCOPES[0]];

/** The variables that must all be set with `MEETINGS_CALENDAR=on` (SA key: see the superRefine, it follows the provider). */
const CALENDAR_REQUIRED_KEYS = [
  "MEETINGS_CALENDAR_DOMAINS",
  "MEETINGS_CALENDAR_WEBHOOK_URL",
  "MEETINGS_CALENDAR_WEBHOOK_HOSTS",
  "SUITE_PUBLIC_URL",
  "ACTIVITIES_API_URL",
] as const;

const HOSTNAME_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Comma (or blank) separated list, trimmed and lower-cased when asked, empties and duplicates dropped; unset = empty. */
const listOf = (lower: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => [
      ...new Set(
        (v ?? "")
          .split(/[\s,]+/)
          .map((x) => (lower ? x.trim().toLowerCase() : x.trim()))
          .filter((x) => x.length > 0),
      ),
    ]);

const oneOf = <const T extends readonly [string, ...string[]]>(values: T, name: string) =>
  z.enum(values, { error: () => `${name} must be one of: ${values.join(", ")}` });

const optionalString = () => z.string().min(1).optional();

const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    ALLOWED_ORIGINS: z
      .string()
      .min(1, "ALLOWED_ORIGINS is required")
      .transform((v) =>
        v
          .split(",")
          .map((o) => o.trim())
          .filter((o) => o.length > 0),
      )
      .refine((origins) => origins.length > 0, "ALLOWED_ORIGINS is empty")
      .refine((origins) => origins.every((o) => o !== "*"), "ALLOWED_ORIGINS must not contain a wildcard"),
    // ─── Identity (JWKS resource server, ADR 20260703-jwt-resource-server-remote-jwks/0010) ─────────────────────
    AUTH_JWKS_URL: z.string().url("AUTH_JWKS_URL must be a valid URL"),
    AUTH_ISSUER: z.string().url("AUTH_ISSUER must be a valid URL"),
    // Suite-wide JWT audience (ADR 20260713-jwt-audience-claim-enforcement): a token without it, or with another value, is a 401.
    AUTH_AUDIENCE: z.string().min(1, "AUTH_AUDIENCE is required"),
    // `auth`: GET /authz/resolve (ADR 20260716-refund-api-authorization-enforcing-resource-server), POST /authz/users/identities (ADR 20260807-live-identity-resolution-by-id-fail-soft),
    // POST /system/service-token (ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049).
    AUTH_BASE_URL: z.string().url("AUTH_BASE_URL must be a valid URL"),
    PORT: z.coerce.number().int().positive().default(8085),
    NODE_ENV: oneOf(["development", "production", "test"], "NODE_ENV").default("development"),

    // ─── The audio bucket (ADR 20260716-eu-object-storage-refund-attachments posture; ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup) ──────────────────────
    // Own bucket and credentials, never another service's. Private: every read
    // is a presigned GET minted after the visibility check.
    MEETINGS_S3_ENDPOINT: z.string().url("MEETINGS_S3_ENDPOINT must be a valid URL"),
    MEETINGS_S3_REGION: z.string().min(1, "MEETINGS_S3_REGION is required"),
    MEETINGS_S3_BUCKET: z.string().min(1, "MEETINGS_S3_BUCKET is required"),
    MEETINGS_S3_ACCESS_KEY_ID: z.string().min(1, "MEETINGS_S3_ACCESS_KEY_ID is required"),
    MEETINGS_S3_SECRET_ACCESS_KEY: z.string().min(1, "MEETINGS_S3_SECRET_ACCESS_KEY is required"),
    MEETINGS_S3_EU_ENDPOINT_HOSTS: z
      .string()
      .optional()
      .transform((v) =>
        (v ?? "")
          .split(",")
          .map((h) => h.trim().toLowerCase())
          .filter((h) => h.length > 0),
      ),

    // ─── notify-api (ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049): in-app notifications as `system:meetings-api` ─
    // All or none; required in production.
    NOTIFY_INTERNAL_URL: z.string().url("NOTIFY_INTERNAL_URL must be a valid URL").optional(),
    SERVICE_CLIENT_ID: optionalString(),
    SERVICE_CLIENT_SECRET: z.string().min(32, "SERVICE_CLIENT_SECRET must be at least 32 characters").optional(),

    // ─── System routes (specs/20261112-time-tracking T9, ADR 20261006-scoped-service-jwt-fourth-notify-caller, 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route) ────────────────────────
    // Audience of the scoped service JWTs the `/system/*` routes accept: auth's SERVICE_AUDIENCE, never
    // the user audience. Unset, every /system request is a 401 (fail closed); tools/env-doctor lists it as
    // required in production. Optional here on purpose: a missing value must close the route, not stop a
    // service that holds people's recordings from starting.
    SERVICE_AUDIENCE: z.string().min(1, "SERVICE_AUDIENCE must not be empty").optional(),

    // ─── Hosts (ADR 20261104-meeting-host-contract-resolve-and-notices) ───────────────────────────────────────────────────
    // The CRM host's base URL (Railway private DNS). Required in production.
    CRM_API_URL: z.string().url("CRM_API_URL must be a valid URL").optional(),
    // The Projects host's base URL (Railway private DNS). Optional: unset in production, a meeting
    // cannot be linked to a project (specs/20261104-meetings A18).
    PROJECTS_API_URL: z.string().url("PROJECTS_API_URL must be a valid URL").optional(),
    // JSON array of host definitions; TEST ONLY, refused in production. Its shape is
    // validated by the host registry (src/hosts/registry.ts).
    MEETINGS_TEST_HOSTS: z.string().optional(),

    // ─── hours-api (specs/20261112-meeting-hours, ADR 20261124-meeting-hours-facts-pushed-by-their-owner-as-a-versioned-state-built-at-send-time-through-an-until-delivered-outbox-and-applied-by-hours-api-only-when-not-older) ───
    // Where the meeting-hours notices are sent, as `system:meetings-api` (scope `meeting-hours-notices.send`, held through the
    // notify group's SERVICE_CLIENT_* above). Required in production (Railway private DNS); `http://localhost:8090` otherwise.
    HOURS_API_URL: z.string().url("HOURS_API_URL must be a valid URL").optional(),

    // ─── AI providers (ADR 20261104-meetings-ai-providers-eu-zero-retention principle, ADR 20261105-meetings-ai-providers-google-cloud-eu providers) ──────────────
    MEETINGS_AI_PROVIDER: oneOf(["real", "fake"], "MEETINGS_AI_PROVIDER").default("real"),
    // Which transcriber (spec A12, ADR 20261110-meetings-transcription-gemini-on-vertex-eu): Gemini on Vertex (default) or Chirp 3, kept for a rollback.
    MEETINGS_TRANSCRIBER: oneOf(["gemini", "chirp"], "MEETINGS_TRANSCRIBER").default("gemini"),
    // Speech-to-Text v2 (Chirp 3): the endpoint host is derived from the location, never configured (S1).
    MEETINGS_SPEECH_LOCATION: optionalString(),
    // Claude on Vertex AI: the base URL is derived from the location (S2); the model id is pinned (S3).
    MEETINGS_VERTEX_LOCATION: optionalString(),
    MEETINGS_VERTEX_MODEL_ID: optionalString(),
    MEETINGS_GCP_PROJECT_ID: optionalString(),
    // Base64 of the runtime service account's JSON key (S4). SECRET: never logged, never echoed.
    MEETINGS_GCP_SERVICE_ACCOUNT_KEY: optionalString(),
    // The transient processing bucket; its location and rules are read at startup (N2).
    MEETINGS_GCS_TRANSIENT_BUCKET: optionalString(),
    // Refused when set (S5): the adapter derives its own base URL and must not be redirected by the environment.
    ANTHROPIC_VERTEX_BASE_URL: z.string().optional(),

    // ─── Calendar (specs/20261126-meeting-scheduling, plan § Google client): ships dark, `off` until the owner's go (T63) ──────────────
    MEETINGS_CALENDAR: oneOf(["on", "off"], "MEETINGS_CALENDAR").default("off"),
    // Fake refused in production, like MEETINGS_AI_PROVIDER.
    MEETINGS_CALENDAR_PROVIDER: oneOf(["real", "fake"], "MEETINGS_CALENDAR_PROVIDER").default("real"),
    // Base64 of the calendar service account's JSON key, a different account from the AI one. SECRET: never logged, never echoed.
    MEETINGS_CALENDAR_SA_KEY: optionalString(),
    // Comma separated, each one of CALENDAR_SCOPE_TABLE; unset = DEFAULT_CALENDAR_SCOPES (the spike's pair).
    MEETINGS_CALENDAR_SCOPES: listOf(false).transform((v) => (v.length === 0 ? [...DEFAULT_CALENDAR_SCOPES] : v)),
    // Domains whose users may use the calendar (AC-1.9), e.g. `welld.ch,welld.it`.
    MEETINGS_CALENDAR_DOMAINS: listOf(true),
    // Public https address Google pushes to, and the hosts it may be on (exact names, no wildcard).
    MEETINGS_CALENDAR_WEBHOOK_URL: optionalString(),
    MEETINGS_CALENDAR_WEBHOOK_HOSTS: listOf(true),
    // The suite's public origin, used in the meeting link written in the event description.
    SUITE_PUBLIC_URL: optionalString(),
    // The activities-api base URL (Railway private DNS), to verify an origin task.
    ACTIVITIES_API_URL: z.string().url("ACTIVITIES_API_URL must be a valid URL").optional(),

    // ─── Worker (ADR 20261104-durable-job-runner-work-queued-state-derived) ──────────────────────────────────────────────────
    MEETINGS_WORKER: oneOf(["on", "off", "only"], "MEETINGS_WORKER").default("on"),
  })
  .superRefine((val, ctx) => {
    const issue = (key: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
    const production = val.NODE_ENV === "production";

    // A user JWT must never be a service credential (ADR 20261006-scoped-service-jwt-fourth-notify-caller). The message names no value.
    if (val.SERVICE_AUDIENCE !== undefined && val.SERVICE_AUDIENCE === val.AUTH_AUDIENCE) {
      issue("SERVICE_AUDIENCE", "SERVICE_AUDIENCE must differ from AUTH_AUDIENCE (ADR 20261006-scoped-service-jwt-fourth-notify-caller)");
    }

    // Bucket residency (AC-4.9), only meaningful once the five values are individually valid.
    const residency = checkEuResidency(val.MEETINGS_S3_ENDPOINT, val.MEETINGS_S3_REGION, val.MEETINGS_S3_EU_ENDPOINT_HOSTS);
    if (residency) {
      issue(isAwsS3Endpoint(val.MEETINGS_S3_ENDPOINT) ? "MEETINGS_S3_REGION" : "MEETINGS_S3_EU_ENDPOINT_HOSTS", residency);
    }

    // notify group: all or none, and required in production.
    const notifySet = NOTIFY_KEYS.filter((key) => val[key] !== undefined);
    if (notifySet.length > 0 && notifySet.length < NOTIFY_KEYS.length) {
      for (const key of NOTIFY_KEYS.filter((k) => val[k] === undefined)) {
        issue(key, `${key} is required when any of ${NOTIFY_KEYS.join(", ")} is set`);
      }
    }
    if (production) {
      for (const key of PRODUCTION_REQUIRED_KEYS) {
        if (val[key] === undefined) issue(key, `${key} is required in production`);
      }
    }

    // Test seams never reach production.
    if (production && val.MEETINGS_AI_PROVIDER === "fake") {
      issue("MEETINGS_AI_PROVIDER", "MEETINGS_AI_PROVIDER=fake is refused in production");
    }
    if (production && val.MEETINGS_TEST_HOSTS !== undefined) {
      issue("MEETINGS_TEST_HOSTS", "MEETINGS_TEST_HOSTS is refused in production");
    }
    if (val.MEETINGS_TEST_HOSTS !== undefined && !production) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(val.MEETINGS_TEST_HOSTS);
      } catch {
        parsed = undefined;
      }
      if (!Array.isArray(parsed)) issue("MEETINGS_TEST_HOSTS", "MEETINGS_TEST_HOSTS must be a JSON array");
    }

    // ─── Calendar ───────────────────────────────────────────────────────────────────────────────────────────────────
    // Messages name the variable only: the key is a secret and nothing else here is worth echoing.
    if (production && val.MEETINGS_CALENDAR_PROVIDER === "fake") {
      issue("MEETINGS_CALENDAR_PROVIDER", "MEETINGS_CALENDAR_PROVIDER=fake is refused in production");
    }
    // Checked whenever set, switch off included: a wrong value should not wait for the owner's go to be noticed.
    if (!val.MEETINGS_CALENDAR_SCOPES.every((scope) => CALENDAR_SCOPE_TABLE.includes(scope))) {
      issue("MEETINGS_CALENDAR_SCOPES", "MEETINGS_CALENDAR_SCOPES holds a scope outside the allowed table");
    } else if (
      val.MEETINGS_CALENDAR === "on" &&
      !(
        val.MEETINGS_CALENDAR_SCOPES.some((s) => (CALENDAR_EVENT_SCOPES as readonly string[]).includes(s)) &&
        val.MEETINGS_CALENDAR_SCOPES.some((s) => (CALENDAR_FREEBUSY_SCOPES as readonly string[]).includes(s))
      )
    ) {
      issue("MEETINGS_CALENDAR_SCOPES", "MEETINGS_CALENDAR_SCOPES needs one events scope and one free/busy scope");
    }
    if (!val.MEETINGS_CALENDAR_DOMAINS.every((d) => HOSTNAME_PATTERN.test(d))) {
      issue("MEETINGS_CALENDAR_DOMAINS", "MEETINGS_CALENDAR_DOMAINS must be a comma separated list of domain names");
    }
    if (!val.MEETINGS_CALENDAR_WEBHOOK_HOSTS.every((h) => HOSTNAME_PATTERN.test(h))) {
      issue("MEETINGS_CALENDAR_WEBHOOK_HOSTS", "MEETINGS_CALENDAR_WEBHOOK_HOSTS must be a comma separated list of exact host names");
    }
    if (val.MEETINGS_CALENDAR_SA_KEY !== undefined) {
      // parseServiceAccountKey is the AI key's parser and names that variable: say this one instead (its messages hold no value).
      const key = parseServiceAccountKey(val.MEETINGS_CALENDAR_SA_KEY, undefined);
      if (key.error) issue("MEETINGS_CALENDAR_SA_KEY", key.error.replaceAll("MEETINGS_GCP_SERVICE_ACCOUNT_KEY", "MEETINGS_CALENDAR_SA_KEY"));
    }
    if (val.MEETINGS_CALENDAR_WEBHOOK_URL !== undefined) {
      let url: URL | undefined;
      try {
        url = new URL(val.MEETINGS_CALENDAR_WEBHOOK_URL);
      } catch {
        url = undefined;
      }
      if (url === undefined || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
        issue("MEETINGS_CALENDAR_WEBHOOK_URL", "MEETINGS_CALENDAR_WEBHOOK_URL must be an https URL without credentials or port");
      } else if (!val.MEETINGS_CALENDAR_WEBHOOK_HOSTS.includes(url.hostname)) {
        issue("MEETINGS_CALENDAR_WEBHOOK_URL", "MEETINGS_CALENDAR_WEBHOOK_URL host is not listed in MEETINGS_CALENDAR_WEBHOOK_HOSTS");
      }
    }
    if (val.SUITE_PUBLIC_URL !== undefined) {
      let url: URL | undefined;
      try {
        url = new URL(val.SUITE_PUBLIC_URL);
      } catch {
        url = undefined;
      }
      const origin =
        url !== undefined &&
        (url.protocol === "https:" || (!production && url.protocol === "http:")) &&
        url.username === "" &&
        url.password === "" &&
        url.pathname === "/" &&
        url.search === "" &&
        url.hash === "";
      if (!origin) {
        issue("SUITE_PUBLIC_URL", `SUITE_PUBLIC_URL must be the suite's origin (${production ? "https" : "http or https"}, no path)`);
      }
    }
    if (val.MEETINGS_CALENDAR === "on") {
      for (const key of CALENDAR_REQUIRED_KEYS) {
        const v = val[key];
        if (v === undefined || (Array.isArray(v) && v.length === 0)) issue(key, `${key} is required with MEETINGS_CALENDAR=on`);
      }
      // The key is the real adapter's credential: the fake provider has none to sign with.
      if (val.MEETINGS_CALENDAR_PROVIDER === "real" && val.MEETINGS_CALENDAR_SA_KEY === undefined) {
        issue("MEETINGS_CALENDAR_SA_KEY", "MEETINGS_CALENDAR_SA_KEY is required with MEETINGS_CALENDAR=on and MEETINGS_CALENDAR_PROVIDER=real");
      }
    }

    // Real providers: everything present (AC-4.9 is only as good as the config being complete)...
    if (val.MEETINGS_AI_PROVIDER === "real") {
      for (const key of REAL_PROVIDER_KEYS) {
        if (val[key] === undefined) issue(key, `${key} is required with MEETINGS_AI_PROVIDER=real`);
      }
    }
    // ...and located in the EU, with a key that is the right kind of key. Checked whenever set, fake
    // provider included: a wrong location should not wait for production to be noticed.
    if (val.MEETINGS_SPEECH_LOCATION !== undefined) {
      const speech = checkSpeechLocation(val.MEETINGS_SPEECH_LOCATION);
      if (speech) issue("MEETINGS_SPEECH_LOCATION", speech);
    }
    if (val.MEETINGS_VERTEX_LOCATION !== undefined) {
      const vertex = checkVertexLocation(val.MEETINGS_VERTEX_LOCATION);
      if (vertex) issue("MEETINGS_VERTEX_LOCATION", vertex);
    }
    if (val.MEETINGS_VERTEX_MODEL_ID !== undefined) {
      const model = checkVertexModelId(val.MEETINGS_VERTEX_MODEL_ID);
      if (model) issue("MEETINGS_VERTEX_MODEL_ID", model);
    }
    // The project id and the bucket name are placed in request paths: a shape check keeps them from steering one.
    if (val.MEETINGS_GCP_PROJECT_ID !== undefined && !GCP_PROJECT_ID_PATTERN.test(val.MEETINGS_GCP_PROJECT_ID)) {
      issue("MEETINGS_GCP_PROJECT_ID", "MEETINGS_GCP_PROJECT_ID is not a valid Google Cloud project id");
    }
    if (val.MEETINGS_GCS_TRANSIENT_BUCKET !== undefined && !GCS_BUCKET_NAME_PATTERN.test(val.MEETINGS_GCS_TRANSIENT_BUCKET)) {
      issue("MEETINGS_GCS_TRANSIENT_BUCKET", "MEETINGS_GCS_TRANSIENT_BUCKET is not a valid bucket name");
    }
    if (val.MEETINGS_GCP_SERVICE_ACCOUNT_KEY !== undefined) {
      if (val.MEETINGS_GCP_PROJECT_ID === undefined) {
        issue("MEETINGS_GCP_PROJECT_ID", "MEETINGS_GCP_PROJECT_ID is required when MEETINGS_GCP_SERVICE_ACCOUNT_KEY is set");
      } else {
        const key = parseServiceAccountKey(val.MEETINGS_GCP_SERVICE_ACCOUNT_KEY, val.MEETINGS_GCP_PROJECT_ID);
        if (key.error) issue("MEETINGS_GCP_SERVICE_ACCOUNT_KEY", key.error);
      }
    }
    const baseUrl = checkNoVertexBaseUrlOverride(val.ANTHROPIC_VERTEX_BASE_URL);
    if (baseUrl) issue("ANTHROPIC_VERTEX_BASE_URL", baseUrl);
  })
  .transform((val) => ({
    ...val,
    // Production has no default: the production check above refuses it unset (`undefined` here only for the types).
    HOURS_API_URL: val.HOURS_API_URL ?? (val.NODE_ENV === "production" ? undefined : LOCAL_HOURS_API_URL),
    // Already validated as a JSON array above; the registry validates each element.
    MEETINGS_TEST_HOSTS: (val.MEETINGS_TEST_HOSTS === undefined ? [] : (JSON.parse(val.MEETINGS_TEST_HOSTS) as unknown[])),
    // Validated above as an origin: normalised to it, so a link is `${SUITE_PUBLIC_URL}/path` without a doubled slash.
    SUITE_PUBLIC_URL: val.SUITE_PUBLIC_URL === undefined ? undefined : new URL(val.SUITE_PUBLIC_URL).origin,
  }));

export type Env = z.output<typeof envSchema>;

export type EnvResult =
  | { readonly ok: true; readonly env: Env }
  | { readonly ok: false; readonly errors: Readonly<Record<string, readonly string[]>> };

/** Pure: no exit, no logging. `env` below is this applied to `process.env`. */
export function parseEnv(source: Readonly<Record<string, string | undefined>>): EnvResult {
  const result = envSchema.safeParse(source);
  if (result.success) return { ok: true, env: result.data };
  const errors: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(z.flattenError(result.error).fieldErrors)) {
    errors[key] = (messages as string[] | undefined) ?? [];
  }
  return { ok: false, errors };
}

const parsed = parseEnv(process.env);

if (!parsed.ok) {
  console.error("Invalid environment variables, fix before starting:");
  for (const [key, messages] of Object.entries(parsed.errors)) {
    // Variable names and value-free messages only: secrets live in this environment.
    console.error(`  ${key}: ${messages.join(", ")}`);
  }
  process.exit(1);
}

export const env: Env = parsed.env;

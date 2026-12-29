import { z } from "zod";
import { parseAllowedDomains } from "../desk/allowedDomains";
import { BUILT_IN_TITLE, TITLE_MAX, parseDeskTitle } from "../desk/deskTitle";

// ─── Schema ──────────────────────────────────────────────────────────────────
//
// projects-api is an authorization-enforcing resource server (specs/20261103-projects, ADR 20260716-refund-api-authorization-enforcing-resource-server).
// It reads CRM company names from crm-api with a service credential (ADR 20261103-projects-api-reads-crm-companies-with-scoped-service-credential),
// OPTIONAL: without CRM_INTERNAL_URL the service starts, a company name is `null` and the company picker answers 503
// `crm_unavailable`, so a developer's local setup keeps working before it is configured. The same credential writes a
// desk's tickets to activities-api (specs/20261221-service-desk-portal), which production requires. The production
// template lists both (tools/env-doctor).

/** The two halves of the service credential, and the two URLs that need it (specs/20261221-service-desk-portal R-N7). */
const CREDENTIAL_KEYS = ["SERVICE_CLIENT_ID", "SERVICE_CLIENT_SECRET"] as const;

/** What production cannot start without since the service desk portal (R-B7). Elsewhere the desk routes answer 503 instead. */
const PRODUCTION_DESK_KEYS = ["ACTIVITIES_INTERNAL_URL", "DESK_PORTAL_URL", "DESK_CODE_PEPPER"] as const;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

/**
 * A bare origin, as a browser sends it in `Origin` (no path, no trailing slash): the portal's CORS answer matches it exactly.
 * `https`, or `http` on a loopback host for a local run (the compose service runs with NODE_ENV=production).
 */
function isPortalOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
}

/** At least 32 bytes, written in base64 (`openssl rand -base64 32`). */
const isPepper = (value: string): boolean => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, "base64").length >= 32;

/** Why a value of `DESK_DEFAULT_TITLE` is refused. Never holds the value. */
const TITLE_REFUSALS = {
  character: "DESK_DEFAULT_TITLE must not hold a line break or another control character",
  too_long: `DESK_DEFAULT_TITLE must be at most ${TITLE_MAX} characters`,
} as const;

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
    // Suite-wide JWT audience (ADR 20260713-jwt-audience-claim-enforcement). A token missing the claim, or carrying
    // a different value, is rejected with 401.
    AUTH_AUDIENCE: z.string().min(1, "AUTH_AUDIENCE is required"),
    // Base URL of the `auth` service: the Bearer-forwarded GET /authz/resolve
    // (ADR 20260716-refund-api-authorization-enforcing-resource-server), POST /authz/users/identities (ADR 20260807-live-identity-resolution-by-id-fail-soft), POST /authz/app-access-check
    // (ADR 20261101-app-access-check-by-user-id-and-directory-app-filter) and, for the service credential, POST /system/service-token (ADR 20261006-scoped-service-jwt-fourth-notify-caller).
    AUTH_BASE_URL: z.string().url("AUTH_BASE_URL must be a valid URL"),
    PORT: z.coerce.number().int().positive().default(8086),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    // ─── crm-api, read as ITSELF (specs/20261103-projects, ADR 20261103-projects-api-reads-crm-companies-with-scoped-service-credential) ───────────────────────
    // projects-api trades its service client for a 5-minute scoped JWT
    // (`crm.companies.read`) at auth and calls crm-api `GET /system/companies`.
    CRM_INTERNAL_URL: z.string().url("CRM_INTERNAL_URL must be a valid URL").optional(),
    SERVICE_CLIENT_ID: z.string().min(1).optional(),
    SERVICE_CLIENT_SECRET: z.string().min(32, "SERVICE_CLIENT_SECRET must be at least 32 characters").optional(),
    // ─── activities-api, written to as ITSELF (specs/20261221-service-desk-portal, the desk-ticket path) ──────────────
    // Base URL of activities-api: `/system/v1/desk-tickets/*` with the same service credential (scope
    // `desk-tickets.write`). Required in production; elsewhere every route that opens or changes a ticket answers 503
    // `desk_unconfigured` without it.
    ACTIVITIES_INTERNAL_URL: z.string().url("ACTIVITIES_INTERNAL_URL must be a valid URL").optional(),
    // ─── The guests' portal (specs/20261221-service-desk-portal) ──────────────────────────────────────────────────────
    // The portal's exact origin (`/portal/v1/*` CORS). Required in production.
    DESK_PORTAL_URL: z
      .string()
      .refine(isPortalOrigin, "DESK_PORTAL_URL must be an https origin without a path (http only on localhost)")
      .optional(),
    // SECRET: keys the HMAC of a guest's sign-in code. Required in production; never echoed.
    DESK_CODE_PEPPER: z.string().refine(isPepper, "DESK_CODE_PEPPER must be base64 of at least 32 bytes").optional(),
    // The title guests see where a desk has none of its own, and on the portal's and the emails' pages that are not a desk's
    // (US-10, AC-10.1). Optional, not one of PRODUCTION_DESK_KEYS: absent, empty or with nothing that can
    // be seen (D52) means "Service desk WellD"; a value the title rule refuses stops the start. Not shared with another service:
    // notify-api is told it with each email.
    DESK_DEFAULT_TITLE: z
      .string()
      .optional()
      .transform((raw, ctx) => {
        const parsed = parseDeskTitle(raw ?? "");
        if (parsed.ok) return parsed.title ?? BUILT_IN_TITLE;
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: TITLE_REFUSALS[parsed.reason] });
        return z.NEVER;
      }),
    // `POST /test/desk-session`, which signs a guest in without a code, for the e2e. auth's pattern. Refused in production.
    ENABLE_TEST_AUTH: z
      .string()
      .optional()
      .transform((v) => v !== undefined && /^(true|1|yes)$/i.test(v)),
    // ─── estimai-api, read as ITSELF (specs/20261103-projects-handoff, ADR 20261104-estimai-api-first-system-route-estimate-man-days-for-a-service-credential) ───────────────────
    // Base URL of estimai-api: `GET /system/estimates/{id}/summary` with the same service
    // credential as crm-api's (scope `estimai.estimates.read`) gives the man-days the fixed-price
    // terms of a project made from a deal copy. Optional: unset, taking such a deal answers 503
    // `estimai_unconfigured`, and nothing else in the module notices.
    ESTIMAI_INTERNAL_URL: z.string().url("ESTIMAI_INTERNAL_URL must be a valid URL").optional(),
    // ─── notify-api, pushed to as ITSELF (specs/20261103-projects-handoff, AC-4.3) ──────────────────
    // Base URL of notify-api: `POST /system/notifications` with the same service credential as
    // crm-api's (scope `notifications.push`, originApp `projects`) tells the ops-manager of a taken
    // deal about the new purchase order. Optional, like ESTIMAI_INTERNAL_URL: unset, or without the
    // service credential, the push is a no-op and the take is unaffected (best-effort, AC-4.4).
    NOTIFY_INTERNAL_URL: z.string().url("NOTIFY_INTERNAL_URL must be a valid URL").optional(),
    // ─── Service credentials accepted on /system/* (specs/20261103-projects-handoff, ADR 20261104-projects-handoff-live-reads-between-crm-and-projects-over-service-credentials) ─────
    // The `aud` of the scoped service JWTs `auth` mints (`POST /system/service-token`);
    // byte-identical to auth's, and different from AUTH_AUDIENCE so a user JWT is never a
    // system credential. Optional so the service starts without it; unset, every /system/*
    // request is a 401 (fail closed). tools/env-doctor lists it as required in production.
    SERVICE_AUDIENCE: z.string().min(1, "SERVICE_AUDIENCE must not be empty").optional(),
    // ─── The domains of Operai's own people (specs/20261221-service-desk R-B3, AC-2.2) ─────────────────────────────
    // Auth's `ALLOWED_SIGNUP_DOMAINS`, byte for byte (env-doctor compares them): an address on one of them is refused on a
    // service desk's list, because that person signs in to Operai and is not a guest. Required: without it nothing would
    // stop a colleague being listed as a guest. Not a secret, but the parser's message never echoes the value.
    ALLOWED_SIGNUP_DOMAINS: z
      .string({ error: "ALLOWED_SIGNUP_DOMAINS is required" })
      .min(1, "ALLOWED_SIGNUP_DOMAINS is required")
      .transform((raw, ctx) => {
        try {
          return parseAllowedDomains(raw);
        } catch (error) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: error instanceof Error ? error.message : "is malformed" });
          return z.NEVER;
        }
      }),
  })
  .superRefine((val, ctx) => {
    if (val.SERVICE_AUDIENCE !== undefined && val.SERVICE_AUDIENCE === val.AUTH_AUDIENCE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SERVICE_AUDIENCE"],
        message: "SERVICE_AUDIENCE must differ from AUTH_AUDIENCE (ADR 20261006-scoped-service-jwt-fourth-notify-caller)",
      });
    }
    // R-N7: either of the two URLs needs both halves; a half needs the other; the pair needs one of the two URLs.
    // NOTIFY_INTERNAL_URL and ESTIMAI_INTERNAL_URL ask for nothing, so a setup with only one of them still starts.
    const needsPair = val.CRM_INTERNAL_URL !== undefined || val.ACTIVITIES_INTERNAL_URL !== undefined;
    const halves = CREDENTIAL_KEYS.filter((key) => val[key] !== undefined).length;
    if (needsPair || halves > 0) {
      for (const key of CREDENTIAL_KEYS.filter((k) => val[k] === undefined)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is required when CRM_INTERNAL_URL, ACTIVITIES_INTERNAL_URL or the other half of the credential is set`,
        });
      }
    }
    if (!needsPair && halves > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CRM_INTERNAL_URL"],
        message: "CRM_INTERNAL_URL (or ACTIVITIES_INTERNAL_URL) is required when SERVICE_CLIENT_ID or SERVICE_CLIENT_SECRET is set",
      });
    }
    if (val.NODE_ENV === "production") {
      for (const key of PRODUCTION_DESK_KEYS.filter((k) => val[k] === undefined)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required in production` });
      }
      if (val.ENABLE_TEST_AUTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ENABLE_TEST_AUTH"],
          message: "ENABLE_TEST_AUTH must not be enabled in production",
        });
      }
    }
  });

export type Env = z.output<typeof envSchema>;

type EnvResult = { ok: true; env: Env } | { ok: false; errors: Record<string, string[]> };

/** The schema over `source`. A failure holds the variables' names and the rules' messages, never a received value. */
export function parseEnv(source: Readonly<Record<string, string | undefined>>): EnvResult {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) return { ok: true, env: parsed.data };
  const errors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    (errors[issue.path.map(String).join(".") || "(env)"] ??= []).push(issue.message);
  }
  return { ok: false, errors };
}

const result = parseEnv(process.env);

if (!result.ok) {
  console.error("❌ Invalid environment variables — fix before starting:");
  for (const [key, messages] of Object.entries(result.errors)) {
    // Messages only — never echo a value (secrets live in this environment).
    console.error(`  ${key}: ${messages.join(", ")}`);
  }
  process.exit(1);
}

export const env = result.env;

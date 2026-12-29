/**
 * env-doctor checker (Phase 1) — a pure function over an already-resolved suite
 * config. Given `{ service: { VAR: value } }` for a target environment, it runs
 * the per-service presence check (Layer A) and the cross-service invariants
 * (Layer B) and returns a flat list of findings. No I/O, no platform access —
 * that's `index.ts`'s job. This is the tested core.
 */

import { createHash } from "node:crypto";
import {
  BACKENDS,
  CORS_REQUIREMENTS,
  DISTINCT_VARS,
  EU_AWS_REGIONS,
  FORBIDDEN_VARS,
  INTERNAL_URL_VARS,
  ISSUER,
  ORIGINS,
  OUTSIDER_PORTAL,
  PRODUCTION_REQUIRED_KEYS,
  PUBLIC_URL_VARS,
  REQUIRED_KEYS,
  S3_RESIDENCY,
  SERVICE_CLIENT_LINKS,
  SHARED_VARS,
  isRailwayRef,
  isSecretRef,
  isSecretVar,
  type ServiceName,
} from "./manifest";
import type { ServiceEnv } from "./parse";
// The one predicate for reserved test domains, shared with auth's own startup validation (pure, no deps).
import { isReservedTestDomain } from "../../auth/src/signup/allowedDomains";

export type { ServiceEnv };

export type Level = "ok" | "warn" | "error";

export interface Finding {
  readonly scope: string; // service name, or "cross-service"
  readonly level: Level;
  readonly message: string;
  readonly fix?: string;
}

export type SuiteEnv = Partial<Record<ServiceName, ServiceEnv>>;

export interface CheckOptions {
  readonly env: string;
  /** production/preview are prod-like: enforce https-public and railway.internal. Local relaxes those. */
  readonly isProdLike: boolean;
  /**
   * Whether the values were supposed to be fully resolved before checking
   * (a pre-resolved `--dir`, or a `--resolve`d template run). When true, a
   * lingering secret ref (`op://…`/`${OP:…}`) is a WARN — you claimed these
   * were resolved but one isn't. When false (offline template mode, the
   * default one-command run), secret refs are expected and accepted silently.
   * Defaults to true to preserve Phase-1 `--dir` semantics.
   */
  readonly resolved?: boolean;
}

const XS = "cross-service";

const fingerprint = (v: string): string => `sha256:${createHash("sha256").update(v).digest("hex").slice(0, 8)}`;

/** `scheme://user:pass@` inside any text (a URL list, JSON, an unparseable value) → `scheme://***@`. */
const USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@,'"]*@/gi;

/**
 * Render a value for a finding message. Secret vars become a non-reversible fingerprint; a URL loses its
 * userinfo, query string and fragment (all three are credential carriers) and, when something was dropped,
 * gains a fingerprint of the original so two URLs that differ only there stay distinguishable.
 */
export function showValue(name: string, v: string): string {
  if (isSecretVar(name)) return `<redacted ${fingerprint(v)}>`;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return v.replace(USERINFO, "$1***@");
  }
  if (!u.username && !u.password && !u.search && !u.hash) return v.replace(USERINFO, "$1***@");
  u.username = "";
  u.password = "";
  u.search = "";
  u.hash = "";
  return `${u.toString().replace(USERINFO, "$1***@")} <userinfo/query redacted ${fingerprint(v)}>`;
}

/** For a value that failed URL parsing: it may still carry a credential, so print only a fingerprint. */
const showInvalid = (v: string): string => `<unparseable, ${fingerprint(v)}>`;

function parseUrl(v: string): URL | null {
  try {
    return new URL(v);
  } catch {
    return null;
  }
}

/** Comma-separated origin list → normalized (no trailing slash) set. */
function parseOrigins(v: string): string[] {
  return v
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

// ── Layer A: per-service required-key presence ──────────────────────────────
function checkRequiredKeys(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  const out: Finding[] = [];
  const resolved = opts.resolved ?? true;
  for (const svc of BACKENDS) {
    const env = suite[svc];
    if (!env) continue; // service not in scope for this run
    // Keys a service treats as optional locally but production must hold (specs/20261103-projects) join the list only for a prod-like env.
    const keys = [...(REQUIRED_KEYS[svc] ?? []), ...(opts.isProdLike ? (PRODUCTION_REQUIRED_KEYS[svc] ?? []) : [])];
    for (const key of keys) {
      const v = env[key];
      if (v === undefined || v === "") {
        out.push({ scope: svc, level: "error", message: `${key} is missing`, fix: `Set ${key} on ${svc}.` });
      } else if (isSecretRef(v) && resolved) {
        // Values were meant to be resolved (pre-resolved --dir, or --resolve),
        // yet this one still points at a secret store. In offline template mode
        // (resolved=false) an unresolved secret ref is expected, so we stay quiet.
        out.push({
          scope: svc,
          level: "warn",
          message: `${key} is still an unresolved secret reference (${v})`,
          fix: `Run with --resolve (or resolve it via \`op read\`) so the doctor sees the real value.`,
        });
      }
    }
  }
  return out;
}

// ── Layer B1: shared vars must be identical ─────────────────────────────────
function checkSharedVars(suite: SuiteEnv): Finding[] {
  const out: Finding[] = [];
  for (const { name, services } of SHARED_VARS) {
    const present = services
      .map((svc) => ({ svc, val: suite[svc]?.[name] }))
      .filter((x): x is { svc: ServiceName; val: string } => x.val !== undefined && x.val !== "");
    if (present.length < 2) continue; // nothing to compare (missing is caught by Layer A)

    // A Railway reference resolves at deploy time to whatever the referenced
    // shared var / secret holds — we can't know that offline, so it can't be
    // compared byte-for-byte against a literal. Compare the concrete LITERALS;
    // treat refs as "assumed to resolve to the shared value".
    const literals = present.filter((x) => !isRailwayRef(x.val) && !isSecretRef(x.val));
    const distinctLiterals = [...new Set(literals.map((x) => x.val))];
    const detail = present.map((x) => `${x.svc}=${showValue(name, x.val)}`).join(", ");

    if (distinctLiterals.length > 1) {
      out.push({
        scope: XS,
        level: "error",
        message: `${name} is not identical across ${services.join(", ")} (${detail})`,
        fix: `Make ${name} one value everywhere — ideally a Railway project Shared Variable referenced as \${{shared.${name}}}.`,
      });
    } else if (distinctLiterals.length === 1 && literals.length < present.length) {
      // Some services use a literal and others a ref — the ref MIGHT resolve to
      // the same thing, but a mixed shape is a drift risk we can't verify offline.
      out.push({
        scope: XS,
        level: "warn",
        message: `${name} mixes a literal and a reference across ${services.join(", ")} (${detail}) — can't verify they match offline`,
        fix: `Use the SAME form everywhere (ideally \${{shared.${name}}} on all), or --resolve to compare real values.`,
      });
    }
  }
  return out;
}

// ── Layer B2: AUTH_ISSUER == auth.BETTER_AUTH_URL ───────────────────────────
function checkIssuerConsistency(suite: SuiteEnv): Finding[] {
  const out: Finding[] = [];
  const authIssuer = suite[ISSUER.authService]?.[ISSUER.authVar];
  if (!authIssuer) return out; // missing caught by Layer A
  if (isRailwayRef(authIssuer) || isSecretRef(authIssuer)) return out; // auth side is a ref → nothing to compare against
  const norm = (s: string) => s.replace(/\/$/, "");
  for (const svc of ISSUER.resourceServers) {
    const iss = suite[svc]?.[ISSUER.issuerVar];
    if (iss === undefined || iss === "") continue;
    if (isRailwayRef(iss) || isSecretRef(iss)) continue; // ref → assumed to resolve to auth's value
    if (norm(iss) !== norm(authIssuer)) {
      out.push({
        scope: XS,
        level: "error",
        message: `${svc}.${ISSUER.issuerVar} (${showValue(ISSUER.issuerVar, iss)}) != ${ISSUER.authService}.${ISSUER.authVar} (${showValue(ISSUER.authVar, authIssuer)}) — the JWT \`iss\` claim won't match`,
        fix: `Set ${svc}.${ISSUER.issuerVar} to auth's public URL (\${{shared.AUTH_ISSUER}}).`,
      });
    }
  }
  return out;
}

// ── Layer B3: internal URLs — http + railway.internal(prod) + port == target PORT ──
function checkInternalUrls(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  const out: Finding[] = [];
  for (const { name, services, target } of INTERNAL_URL_VARS) {
    for (const svc of services) {
      const v = suite[svc]?.[name];
      if (v === undefined || v === "" || isSecretRef(v)) continue;
      if (isRailwayRef(v)) continue; // ${{svc.PORT}} form — self-consistent, the recommended shape
      const url = parseUrl(v);
      if (!url) {
        out.push({ scope: svc, level: "error", message: `${name} is not a valid URL (${showInvalid(v)})` });
        continue;
      }
      if (url.protocol !== "http:") {
        out.push({
          scope: svc,
          level: "error",
          message: `${name} must be http:// on the private network, got ${url.protocol}// (${showValue(name, v)})`,
          fix: `Private networking carries no TLS — use http://${target}.railway.internal:<PORT>.`,
        });
      }
      if (opts.isProdLike && !url.hostname.endsWith(".railway.internal")) {
        out.push({
          scope: svc,
          level: "error",
          message: `${name} should call ${target} over private networking but points at ${url.hostname} (${showValue(name, v)})`,
          fix: `Use http://\${{${target}.RAILWAY_PRIVATE_DOMAIN}}:\${{${target}.PORT}} (a CALL, not a public URL).`,
        });
      }
      // Host consistency vs the target service's ACTUAL private domain.
      //
      // Railway pins `RAILWAY_PRIVATE_DOMAIN` at service CREATION and it does
      // NOT follow a later rename — in production `notify-api` answers to
      // `operai.railway.internal` and `refund-api` to
      // `operai-b6e4.railway.internal`, neither matching its display name. So
      // the `.railway.internal` suffix test above is NOT sufficient: a
      // hardcoded `http://notify-api.railway.internal:8080` passes it while
      // resolving to nothing, which is exactly how auth's invitation emails and
      // refund-api's decision/paid pushes silently failed in production
      // (2026-07-31) — the URL looked right in the dashboard AND passed this
      // doctor. Only checkable with --live (Railway injects the var); a no-op
      // against the offline templates, where the recommended `${{…}}` ref form
      // has already short-circuited above.
      const targetPrivateDomain = suite[target]?.["RAILWAY_PRIVATE_DOMAIN"];
      if (
        opts.isProdLike &&
        targetPrivateDomain &&
        !isRailwayRef(targetPrivateDomain) &&
        url.hostname.endsWith(".railway.internal") &&
        url.hostname !== targetPrivateDomain
      ) {
        out.push({
          scope: svc,
          level: "error",
          message: `${name} points at ${url.hostname}, but ${target}'s actual private domain is ${targetPrivateDomain} — that hostname does not resolve`,
          fix: `Railway pins the private domain at service creation; it does NOT follow a rename. Use http://\${{${target}.RAILWAY_PRIVATE_DOMAIN}}:\${{${target}.PORT}} so it always resolves.`,
        });
      }

      // Port consistency vs the target service's PORT.
      const targetPort = suite[target]?.["PORT"];
      if (url.port && targetPort && !isRailwayRef(targetPort) && url.port !== targetPort) {
        out.push({
          scope: svc,
          level: "error",
          message: `${name} targets port ${url.port} but ${target}.PORT is ${targetPort}`,
          fix: `A service listens on ONE port — reference \${{${target}.PORT}} instead of hardcoding.`,
        });
      }
    }
  }
  return out;
}

// ── Layer B4: public URLs — https + not localhost/internal in prod ──────────
function checkPublicUrls(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  const out: Finding[] = [];
  if (!opts.isProdLike) return out; // localhost is fine locally
  for (const { name, services } of PUBLIC_URL_VARS) {
    for (const svc of services) {
      const v = suite[svc]?.[name];
      if (v === undefined || v === "" || isSecretRef(v) || isRailwayRef(v)) continue;
      const url = parseUrl(v);
      if (!url) {
        out.push({ scope: svc, level: "error", message: `${name} is not a valid URL (${showInvalid(v)})` });
        continue;
      }
      if (url.hostname === "localhost" || url.hostname.endsWith(".railway.internal") || url.protocol !== "https:") {
        out.push({
          scope: svc,
          level: "error",
          message: `${name} must be a public https:// URL in ${opts.env}, got ${showValue(name, v)}`,
          fix: `${name} is browser-facing / a JWT claim — never localhost or *.railway.internal in prod.`,
        });
      }
    }
  }
  return out;
}

// ── Layer B5: ALLOWED_ORIGINS ⊇ required frontend origins (CORS) ─────────────
function checkCors(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  const out: Finding[] = [];
  const origins = ORIGINS[opts.env] ?? {};
  for (const { backend, mustAllow } of CORS_REQUIREMENTS) {
    const raw = suite[backend]?.["ALLOWED_ORIGINS"];
    if (raw === undefined || raw === "" || isSecretRef(raw) || isRailwayRef(raw)) continue;
    const allowed = parseOrigins(raw);
    for (const fe of mustAllow) {
      const feOrigin = origins[fe];
      if (feOrigin === undefined) {
        out.push({
          scope: backend,
          level: "warn",
          message: `can't verify ALLOWED_ORIGINS includes ${fe} — no origin for ${fe} in the manifest for env "${opts.env}"`,
          fix: `Add ${fe}'s origin to ORIGINS.${opts.env} in tools/env-doctor/manifest.ts.`,
        });
        continue;
      }
      if (feOrigin === null) continue; // explicitly unknown → skip
      if (!allowed.includes(feOrigin.replace(/\/$/, ""))) {
        out.push({
          scope: backend,
          level: "error",
          message: `${backend}.ALLOWED_ORIGINS is missing ${fe}'s origin ${feOrigin}`,
          fix: `Add ${feOrigin} to ${backend}.ALLOWED_ORIGINS (comma-separated, no trailing slash).`,
        });
      }
    }
  }
  return out;
}

const isEmpty = (v: string | undefined): v is undefined => v === undefined || v === "";
/** A concrete value: neither a Railway reference nor a secret-store reference (so it can be compared or measured). */
const isConcrete = (v: string): boolean => !isRailwayRef(v) && !isSecretRef(v);

// ── Layer B6: pairs that must DIFFER (SERVICE_AUDIENCE vs AUTH_AUDIENCE) ─────
function checkDistinctVars(suite: SuiteEnv): Finding[] {
  const out: Finding[] = [];
  for (const { a, b, services, why } of DISTINCT_VARS) {
    for (const svc of services) {
      const va = suite[svc]?.[a];
      const vb = suite[svc]?.[b];
      if (isEmpty(va) || isEmpty(vb)) continue; // missing is caught by Layer A
      // Textually identical covers two equal literals AND the same reference written twice.
      if (va === vb) {
        out.push({
          scope: svc,
          level: "error",
          message: `${svc}.${a} must differ from ${svc}.${b} but they are the same (${showValue(a, va)}) — ${why}`,
          fix: `Give ${a} its own value, distinct from ${b}.`,
        });
      }
    }
  }
  return out;
}

// ── Layer B7: vars a service must not hold ──────────────────────────────────
// Presence of the NAME is the finding, whatever the value (even empty): the
// retirement is "deleted from the service's settings", and the message carries
// the name only — the value of a forbidden variable is never shown.
function checkForbiddenVars(suite: SuiteEnv): Finding[] {
  const out: Finding[] = [];
  for (const { name, services, why } of FORBIDDEN_VARS) {
    for (const svc of services) {
      const env = suite[svc];
      if (env !== undefined && Object.prototype.hasOwnProperty.call(env, name)) {
        out.push({
          scope: svc,
          level: "error",
          message: `${svc} must not hold ${name} — ${why}`,
          fix: `Remove ${name} from ${svc}.`,
        });
      }
    }
  }
  return out;
}

// ── Layer B8: service-token client credentials match auth's registry ─────────
// Values are NEVER put in a message: only names, lengths and yes/no outcomes.
const CLIENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function checkServiceClients(suite: SuiteEnv): Finding[] {
  const out: Finding[] = [];
  for (const link of SERVICE_CLIENT_LINKS) {
    const callerEnv = suite[link.caller];
    const regEnv = suite[link.registry.service];
    if (!callerEnv || !regEnv) continue; // a side is out of scope for this run
    const id = callerEnv[link.idVar];
    const secret = callerEnv[link.secretVar];
    const raw = regEnv[link.registry.var];
    const regName = `${link.registry.service}.${link.registry.var}`;
    if (isEmpty(id) || isEmpty(secret) || isEmpty(raw)) continue; // missing is caught by Layer A

    if (isConcrete(id) && (id.length > 64 || !CLIENT_ID_PATTERN.test(id))) {
      out.push({
        scope: link.caller,
        level: "error",
        message: `${link.idVar} is not a valid client id (lower-case alphanumerics and single hyphens, at most 64 chars)`,
      });
    }
    if (isConcrete(secret) && secret.length < 32) {
      out.push({
        scope: link.caller,
        level: "error",
        message: `${link.secretVar} is shorter than 32 characters (length ${secret.length})`,
        fix: `Generate a random secret of at least 32 characters.`,
      });
    }

    let registry: unknown;
    try {
      registry = JSON.parse(raw);
    } catch {
      // A whole-value reference (${{shared.X}} / ${OP:…}) cannot be read offline; anything else is malformed.
      if (isRailwayRef(raw) || isSecretRef(raw)) continue;
      out.push({ scope: link.registry.service, level: "error", message: `${regName} is not valid JSON` });
      continue;
    }
    if (typeof registry !== "object" || registry === null || Array.isArray(registry)) {
      out.push({ scope: link.registry.service, level: "error", message: `${regName} must be a JSON object keyed by client id` });
      continue;
    }
    const entry = Object.hasOwn(registry, id) ? (registry as Record<string, unknown>)[id] : undefined;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      out.push({
        scope: XS,
        level: "error",
        message: `${regName} has no entry for client id "${id}" (${link.caller}.${link.idVar}) — the token endpoint would answer 401 to ${link.caller}`,
        fix: `Add an entry for "${id}" to ${regName}.`,
      });
      continue;
    }
    const { secret: regSecret, scope } = entry as { secret?: unknown; scope?: unknown };
    if (typeof regSecret !== "string" || regSecret === "") {
      out.push({ scope: link.registry.service, level: "error", message: `${regName} entry "${id}" has no secret` });
    } else if (regSecret === secret) {
      // identical text: the same literal or the same reference — drift-proof by construction
    } else if (isConcrete(regSecret) && isConcrete(secret)) {
      out.push({
        scope: XS,
        level: "error",
        message: `${link.caller}.${link.secretVar} does not match the secret in ${regName} entry "${id}" — the token endpoint would answer 401 to ${link.caller}`,
        fix: `Make the two byte-for-byte identical (ideally one shared reference used in both).`,
      });
    } else {
      out.push({
        scope: XS,
        level: "warn",
        message: `${link.caller}.${link.secretVar} and the secret in ${regName} entry "${id}" are written differently (reference vs literal, or two references) — can't verify they match offline`,
        fix: `Use the SAME reference in both, or run --resolve / --live to compare real values.`,
      });
    }
    if (typeof regSecret === "string" && isConcrete(regSecret) && (regSecret.length < 32 || regSecret.length > 256)) {
      out.push({
        scope: link.registry.service,
        level: "error",
        message: `${regName} entry "${id}" secret must be 32–256 characters (length ${regSecret.length})`,
      });
    }
    const scopes = typeof scope === "string" ? scope.split(/\s+/).filter(Boolean) : [];
    for (const required of link.requiredScopes) {
      if (!scopes.includes(required)) {
        out.push({
          scope: link.registry.service,
          level: "error",
          message: `${regName} entry "${id}" lacks the "${required}" scope`,
          fix: `Add "${required}" to the "scope" of that entry.`,
        });
      }
    }
    for (const held of scopes) {
      if (!link.requiredScopes.includes(held)) {
        out.push({
          scope: link.registry.service,
          level: "error",
          message: `${regName} entry "${id}" holds the "${held}" scope, which ${link.caller} does not need`,
          fix: `Remove "${held}" from the "scope" of that entry (least privilege).`,
        });
      }
    }
  }
  return out;
}

// ── Layer B9: object-storage residency (mirrors each service's s3Residency.ts) ──
function checkS3Residency(suite: SuiteEnv): Finding[] {
  const out: Finding[] = [];
  for (const { service, prefix } of S3_RESIDENCY) {
    const env = suite[service];
    if (!env) continue;
    const endpoint = env[`${prefix}_ENDPOINT`];
    const region = env[`${prefix}_REGION`];
    const hostsRaw = env[`${prefix}_EU_ENDPOINT_HOSTS`];
    if (isEmpty(endpoint) || !isConcrete(endpoint)) continue;
    const url = parseUrl(endpoint);
    if (!url) {
      out.push({ scope: service, level: "error", message: `${prefix}_ENDPOINT is not a valid URL` });
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (host.endsWith(".amazonaws.com")) {
      if (!isEmpty(region) && isConcrete(region) && !EU_AWS_REGIONS.includes(region)) {
        out.push({
          scope: service,
          level: "error",
          message: `${prefix}_REGION "${region}" is not an EU AWS region (data residency)`,
          fix: `Use one of ${EU_AWS_REGIONS.join(", ")}.`,
        });
      }
      continue;
    }
    if (!isEmpty(hostsRaw) && !isConcrete(hostsRaw)) continue;
    const hosts = (hostsRaw ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (hosts.length === 0) {
      out.push({
        scope: service,
        level: "error",
        message: `${prefix}_ENDPOINT is a non-AWS host (${host}) but ${prefix}_EU_ENDPOINT_HOSTS is empty — residency cannot be verified, the service refuses to start (data residency)`,
        fix: `Set ${prefix}_EU_ENDPOINT_HOSTS to the EU endpoint host suffix(es).`,
      });
    } else if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
      out.push({
        scope: service,
        level: "error",
        message: `${prefix}_ENDPOINT host ${host} matches no entry of ${prefix}_EU_ENDPOINT_HOSTS (${hosts.join(", ")}) — the service refuses to start (data residency)`,
      });
    }
  }
  return out;
}

// ── Layer B9: a reserved test domain must not be an allowed sign-up domain in production ──
// specs/20261105-signup-gate plan.md amendment 2026-11-05: `operai.test` is local/e2e configuration only. auth exits at
// startup on it under NODE_ENV=production; this reports it before the deploy.
function checkSignupDomains(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  if (!opts.isProdLike) return [];
  const raw = suite.auth?.ALLOWED_SIGNUP_DOMAINS;
  if (isEmpty(raw) || !isConcrete(raw)) return [];
  const reserved = raw
    .split(",")
    .map((d) => d.trim())
    .filter((d) => d !== "" && isReservedTestDomain(d));
  if (reserved.length === 0) return [];
  return [
    {
      scope: "auth",
      level: "error",
      message: `ALLOWED_SIGNUP_DOMAINS contains a reserved test domain (${reserved.join(", ")}) — auth refuses to start in production, and the gate would admit anyone who can register such an address`,
      fix: "Set ALLOWED_SIGNUP_DOMAINS to the real company domains only (welld.ch,welld.it).",
    },
  ];
}

// ── Layer B10: meetings-api's model id (mirrors meetings-api/src/lib/residency.ts checkVertexModelId) ──
/** Same pattern as residency.ts S3: a bare Claude model id. A `/` (a resource path such as `publishers/…`) never matches. */
const MODEL_ID_PATTERN = /^claude-[a-z0-9.@-]+$/;
/** The committed-template spelling of "an operator must fill this in". */
const isSetMePlaceholder = (v: string): boolean => v.startsWith("SET-ME");

function checkMeetingsModelId(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  const name = "MEETINGS_VERTEX_MODEL_ID";
  const v = suite["meetings-api"]?.[name];
  // Missing is Layer A's finding; a Railway/secret reference is unknowable here.
  if (isEmpty(v) || !isConcrete(v)) return [];
  const scope = "meetings-api";
  if (isSetMePlaceholder(v)) {
    // The production template ships a placeholder by design; only a run that claims its values are
    // real (a resolved --dir, local) should say it is still unset. Offline template mode stays quiet.
    return (opts.resolved ?? true)
      ? [
          {
            scope,
            level: "warn",
            message: `${name} is still a SET-ME placeholder — the service cannot start`,
            fix: `Set ${name} to the pinned bare Claude model id (claude-...).`,
          },
        ]
      : [];
  }
  // Names only: the value is never printed.
  if (v.includes("/")) {
    return [
      {
        scope,
        level: "error",
        message: `${name} must be a bare model id, not a resource path (contains "/") — the service refuses to start`,
        fix: `Use only the model id (claude-...), without publishers/…/models/.`,
      },
    ];
  }
  if (!MODEL_ID_PATTERN.test(v)) {
    return [
      {
        scope,
        level: "error",
        message: `${name} must be a Claude model id (claude-...) — the service refuses to start`,
        fix: `Use the bare model id, e.g. claude-<name>-<version>.`,
      },
    ];
  }
  if (/fable|mythos/i.test(v)) {
    return [
      {
        scope,
        level: "error",
        message: `${name} names a model Google retains prompts and responses for (data residency) — the service refuses to start`,
        fix: `Pin a Claude model that is not designated Advanced AI on Vertex.`,
      },
    ];
  }
  return [];
}

// ── Layer B11: the guests' portal (specs/20261221-service-desk-portal) ───────
// Mirrors projects-api/src/lib/env.ts (origin, pepper, test sign-in) and desk-portal/buildConfig.ts (the two build addresses).
// notify-api's own check of DESK_PORTAL_URL is looser, so the rule is applied to both services here.
/** Standard base64 of at least 32 bytes; a URL-safe value (`-`, `_`) is refused, as projects-api does. */
const isPepper = (v: string): boolean => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && Buffer.from(v, "base64").length >= 32;

function checkDeskPortal(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  const out: Finding[] = [];
  const { frontend, varName, services } = OUTSIDER_PORTAL;
  const origin = ORIGINS[opts.env]?.[frontend];
  if (origin) {
    for (const svc of services) {
      const v = suite[svc]?.[varName];
      if (isEmpty(v) || !isConcrete(v) || v === origin) continue;
      out.push({
        scope: svc,
        level: "error",
        message: `${varName} must be exactly the portal's origin ${origin} (no path, no final slash), got ${showValue(varName, v)}`,
        fix: `Set ${svc}.${varName}=${origin}.`,
      });
    }
    for (const backend of BACKENDS) {
      const raw = suite[backend]?.["ALLOWED_ORIGINS"];
      if (isEmpty(raw)) continue;
      // Entry by entry: a list may mix references and literals.
      if (parseOrigins(raw).some((entry) => parseUrl(entry)?.origin === origin)) {
        out.push({
          scope: backend,
          level: "error",
          message: `${backend}.ALLOWED_ORIGINS holds the guests' portal origin ${origin}; no service trusts it there (projects-api takes it from ${varName})`,
          fix: `Remove ${origin} from ${backend}.ALLOWED_ORIGINS.`,
        });
      }
    }
  }

  const projects = suite["projects-api"];
  const pepper = projects?.["DESK_CODE_PEPPER"];
  if (!isEmpty(pepper) && isConcrete(pepper) && !isPepper(pepper)) {
    out.push({
      scope: "projects-api",
      level: "error",
      message: "DESK_CODE_PEPPER must be standard base64 of at least 32 bytes (URL-safe base64 is refused): the service refuses to start",
      fix: "Make a new one with `openssl rand -base64 32`.",
    });
  }
  if (opts.isProdLike && /^(true|1|yes)$/i.test(projects?.["ENABLE_TEST_AUTH"] ?? "")) {
    out.push({
      scope: "projects-api",
      level: "error",
      message: "ENABLE_TEST_AUTH must not be on in production: the service refuses to start (it would sign a guest in without a code)",
      fix: "Remove ENABLE_TEST_AUTH from projects-api.",
    });
  }

  const api = suite[frontend]?.["VITE_PROJECTS_API_URL"];
  if (!isEmpty(api) && isConcrete(api)) {
    const url = parseUrl(api);
    if (url && (url.pathname !== "/" || url.search !== "" || url.hash !== "")) {
      out.push({
        scope: frontend,
        level: "error",
        message: `VITE_PROJECTS_API_URL must be projects-api's origin without a path, got ${showValue("VITE_PROJECTS_API_URL", api)}: the portal's build fails`,
      });
    }
  }
  const privacy = suite[frontend]?.["VITE_PRIVACY_NOTICE_URL"];
  if (opts.isProdLike && !isEmpty(privacy) && isConcrete(privacy) && parseUrl(privacy)?.hostname.endsWith(".invalid")) {
    out.push({
      scope: frontend,
      level: "error",
      message: "VITE_PRIVACY_NOTICE_URL is a placeholder address: the portal's production build refuses it",
      fix: "Use the privacy notice address management gives.",
    });
  }
  return out;
}

export function checkSuite(suite: SuiteEnv, opts: CheckOptions): Finding[] {
  return [
    ...checkRequiredKeys(suite, opts),
    ...checkSharedVars(suite),
    ...checkIssuerConsistency(suite),
    ...checkInternalUrls(suite, opts),
    ...checkPublicUrls(suite, opts),
    ...checkCors(suite, opts),
    ...checkDistinctVars(suite),
    ...checkForbiddenVars(suite),
    ...checkServiceClients(suite),
    ...checkS3Residency(suite),
    ...checkSignupDomains(suite, opts),
    ...checkMeetingsModelId(suite, opts),
    ...checkDeskPortal(suite, opts),
  ];
}

export const hasErrors = (findings: Finding[]): boolean => findings.some((f) => f.level === "error");

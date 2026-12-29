/**
 * Service-token client (specs/20261103-projects, copied from crm-api; ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049).
 * Exchanges `SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET` for the 5-minute RS256
 * service JWT `auth POST /system/service-token` mints, and hands it to `crm.ts` as
 * the Bearer credential for crm-api's `/system/companies` (scope `crm.companies.read`,
 * ADR 20261103-projects-api-reads-crm-companies-with-scoped-service-credential).
 *
 * - Cached in memory; refetched once the token is within 60 s of expiry.
 * - SINGLE-FLIGHT: concurrent callers share one in-flight exchange (a burst of
 *   notifications must not spend `auth`'s rate limit on N identical mints). A
 *   failed exchange is not remembered, so the next call retries.
 * - The exchange has a timeout and refuses redirects: the body carries the
 *   secret, and a redirect would replay it to another host.
 * - NEVER logs, and never puts in an error message, the secret or any token —
 *   errors name the HTTP status only (the response body is not read on a
 *   failure: it could echo what was sent).
 *
 * No `env` import: the provider takes its settings, so tests build their own
 * with a stubbed `fetch` and clock. `serviceTokens` (bottom) is the one wired
 * from the environment.
 */

// shared-copy:begin serviceToken
// Byte-identical in inventory-api, refund-api, estimai-api, crm-api and notify-api;
// checked by scripts/check-shared-copies.ts (mise run shared:check). Edit every copy together.
import { env } from "./env";

/** Refetch this long before the token's own expiry. */
const REFRESH_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;

export interface ServiceTokenProviderOptions {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Looked up per call (default: the global `fetch`) so a spied global is honoured. */
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

export interface ServiceTokenProvider {
  getToken(): Promise<string>;
  /**
   * Forget `token` (a 401 from notify-api said it is no good). A no-op when a
   * different token is cached now, so a late 401 about an old token cannot
   * discard a fresh one.
   */
  invalidate(token: string): void;
}

export class ServiceTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceTokenError";
  }
}

export function createServiceTokenProvider(options: ServiceTokenProviderOptions): ServiceTokenProvider {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let cached: { token: string; usableUntil: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function exchange(): Promise<string> {
    const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    let res: Response;
    try {
      res = await doFetch(`${options.baseUrl}/system/service-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: options.clientId, clientSecret: options.clientSecret }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      throw new ServiceTokenError(
        `service-token request failed (${error instanceof Error ? error.name : "unknown error"})`,
      );
    }
    if (!res.ok) throw new ServiceTokenError(`auth /system/service-token responded with HTTP ${res.status}`);

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ServiceTokenError("auth /system/service-token returned an unreadable body");
    }
    const { token, expiresInSeconds } = (body ?? {}) as Record<string, unknown>;
    if (typeof token !== "string" || token === "" || typeof expiresInSeconds !== "number" || !(expiresInSeconds > 0)) {
      throw new ServiceTokenError("auth /system/service-token returned an unexpected body");
    }

    const usableUntil = now() + expiresInSeconds * 1000 - REFRESH_MARGIN_MS;
    // A token that lives no longer than the margin is good for this use only.
    cached = usableUntil > now() ? { token, usableUntil } : null;
    return token;
  }

  return {
    async getToken() {
      if (cached && cached.usableUntil > now()) return cached.token;
      inflight ??= exchange().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    invalidate(token) {
      if (cached?.token === token) cached = null;
    },
  };
}
// shared-copy:end serviceToken

/** What decides whether there is a service credential to speak of (env.ts has checked that the halves come together). */
export interface ServiceTokenSettings {
  readonly AUTH_BASE_URL: string;
  readonly CRM_INTERNAL_URL?: string | undefined;
  readonly ACTIVITIES_INTERNAL_URL?: string | undefined;
  readonly SERVICE_CLIENT_ID?: string | undefined;
  readonly SERVICE_CLIENT_SECRET?: string | undefined;
}

export function serviceTokensFromEnv(settings: ServiceTokenSettings): ServiceTokenProvider | null {
  return (settings.CRM_INTERNAL_URL || settings.ACTIVITIES_INTERNAL_URL) && settings.SERVICE_CLIENT_ID && settings.SERVICE_CLIENT_SECRET
    ? createServiceTokenProvider({
        baseUrl: settings.AUTH_BASE_URL,
        clientId: settings.SERVICE_CLIENT_ID,
        clientSecret: settings.SERVICE_CLIENT_SECRET,
      })
    : null;
}

/**
 * The provider wired from the environment, or `null` when neither crm-api nor activities-api is configured (env.ts):
 * company lookups and team reads then answer "unavailable", and the desk-ticket path "not configured".
 */
export const serviceTokens: ServiceTokenProvider | null = serviceTokensFromEnv(env);

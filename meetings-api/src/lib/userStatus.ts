/**
 * Is this account still there? (specs/20261126-meeting-scheduling T28; plan.md § Reminders, deactivation; ADR candidate C5; AC-10.1)
 *
 * `auth` pushes nothing to resource servers when it soft-deletes an account (ADR 20260714-invitation-activation-hooks-soft-delete-
 * lifecycle, point 3), so the deactivation job asks. The question is auth's `POST /system/users/status`:
 *
 *   body   { ids: string[] }                       1..100 ids
 *   200    { items: [{ id, status }] }             status: "active" | "deleted" | "unknown", nothing else (no name, no address)
 *
 * It is a service route: the Bearer credential is meetings-api's service JWT (`lib/serviceToken.ts`, sub `system:meetings-api`),
 * which must carry the scope `users.status.read` (auth's `SERVICE_CLIENTS` entry grants it; the receiving route checks it). Nothing
 * else is sent: no user token, no address.
 *
 * What an answer is allowed to mean. ONLY `deleted` ever leads to an action (cancelling meetings), so everything doubtful reads as
 * "not deleted":
 *
 *   - an id the answer does not mention reads `unknown`; an item for an id nobody asked about is ignored;
 *   - a status outside the three, an item without a string id, a body that is not `{ items: [...] }`: the whole batch is `malformed`
 *     and is NOT used (a half-trusted answer must not cancel anything);
 *   - 401 retries once with a fresh token; 403 / 404 / 422 / 429 / 5xx, a timeout, no credential: that batch is unavailable. The
 *     rest of the ids are not asked after a failure (a rate limit must not be hammered): what was answered before it is returned,
 *     and `complete` is `false`, so the caller knows to come back.
 *
 * Logs name a closed code only: never an id, a token or auth's body.
 */

import { env } from "./env";
import { serviceTokens, type ServiceTokenProvider } from "./serviceToken";

export type UserStatus = "active" | "deleted" | "unknown";

/** The route's cap on ids per request. */
export const USER_STATUS_BATCH = 100;
/** The scope the route requires (documented here; the token is minted by auth for the client entry, not requested). */
export const USERS_STATUS_SCOPE = "users.status.read";
const REQUEST_TIMEOUT_MS = 5_000;
const PATH = "/system/users/status";

export type UserStatusFailureCode = "no_credential" | "unavailable" | "timeout" | "unauthorized" | "rejected" | "rate_limited" | "malformed";

export interface UserStatusAnswer {
  /** Every id that was asked in a batch that was answered; `unknown` when auth did not say. Ids of a failed batch are absent. */
  readonly statuses: ReadonlyMap<string, UserStatus>;
  /** `false` when a batch could not be answered; `failure` says why (the first one). */
  readonly complete: boolean;
  readonly failure: UserStatusFailureCode | null;
}

export interface UserStatusDeps {
  /** Default: `AUTH_BASE_URL`. */
  readonly baseUrl?: string;
  /** `null` = no credential configured. Default: the environment's. */
  readonly tokens?: ServiceTokenProvider | null;
  /** Default: the global `fetch`, looked up per call so a spied global is honoured. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

let testDeps: UserStatusDeps = {};
/** Tests only. */
export function setUserStatusDepsForTests(deps: UserStatusDeps | null): void {
  testDeps = deps ?? {};
}

const STATUSES: ReadonlySet<string> = new Set(["active", "deleted", "unknown"]);

type BatchResult = { readonly ok: true; readonly statuses: Map<string, UserStatus> } | { readonly ok: false; readonly code: UserStatusFailureCode };
const failed = (code: UserStatusFailureCode): BatchResult => ({ ok: false, code });

/** One request for at most 100 distinct ids. NEVER throws. */
async function askBatch(ids: readonly string[], deps: UserStatusDeps): Promise<BatchResult> {
  const tokens = deps.tokens !== undefined ? deps.tokens : serviceTokens;
  if (!tokens) return failed("no_credential");
  const baseUrl = (deps.baseUrl ?? env.AUTH_BASE_URL).replace(/\/+$/, "");
  const doFetch = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  try {
    for (let attempt = 0; ; attempt++) {
      const token = await tokens.getToken();
      const res = await doFetch(`${baseUrl}${PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
        signal: AbortSignal.timeout(deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
        // The service token travels with this request: never let a redirect carry it elsewhere.
        redirect: "error",
      });

      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        if (attempt === 0) {
          // The cached token may have been revoked or rotated: one fresh one, then give up for this run.
          tokens.invalidate(token);
          continue;
        }
        return failed("unauthorized");
      }
      if (res.status === 429) {
        await res.body?.cancel().catch(() => {});
        return failed("rate_limited");
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return failed(res.status >= 500 ? "unavailable" : "rejected");
      }

      const body = (await res.json().catch(() => null)) as { items?: unknown } | null;
      if (!body || !Array.isArray(body.items)) return failed("malformed");
      const asked = new Set(ids);
      const answered = new Map<string, UserStatus>();
      for (const item of body.items as unknown[]) {
        const { id, status } = (item ?? {}) as { id?: unknown; status?: unknown };
        if (typeof id !== "string" || typeof status !== "string" || !STATUSES.has(status)) return failed("malformed");
        if (asked.has(id)) answered.set(id, status as UserStatus);
      }
      // What auth did not mention is not known to be deleted.
      return { ok: true, statuses: new Map(ids.map((id) => [id, answered.get(id) ?? "unknown"] as const)) };
    }
  } catch (error) {
    // Our own ServiceTokenError (status only) or the runtime's fetch error: neither holds a secret or a token.
    return failed(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unavailable");
  }
}

/**
 * The status of each distinct id, in batches of 100, one batch after the other. Stops at the first batch that fails and returns
 * what was answered so far. NEVER throws.
 */
export async function fetchUserStatuses(userIds: readonly string[], deps: UserStatusDeps = testDeps): Promise<UserStatusAnswer> {
  const distinct = [...new Set(userIds)];
  const statuses = new Map<string, UserStatus>();
  for (let from = 0; from < distinct.length; from += USER_STATUS_BATCH) {
    const result = await askBatch(distinct.slice(from, from + USER_STATUS_BATCH), deps);
    if (!result.ok) {
      console.warn(`[calendar] user status not available code=${result.code}`);
      return { statuses, complete: false, failure: result.code };
    }
    for (const [id, status] of result.statuses) statuses.set(id, status);
  }
  return { statuses, complete: true, failure: null };
}

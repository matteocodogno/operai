/**
 * Operai people to email addresses, as the caller (specs/20261126-meeting-scheduling plan.md § Create, step 1; AC-1.9).
 *
 * `GET {AUTH_BASE_URL}/authz/users/directory` with the caller's own Bearer forwarded verbatim (no new credential: the caller holds
 * `meetings:access`, which opens the directory, ADR 20261104-user-directory-gate-meetings-access). The answer is the active roster
 * only (`{ users: [{ id, name, email, entity }] }`, soft-deleted users never appear), so an id absent from it is `inactive`.
 *
 * The result is a value, not a throw, so the route decides its own answer:
 *
 *   `ok`                    every id mapped to a lower-cased email
 *   `inactive`              these ids are not in the active roster (the route answers 422 on `participants[i]`)
 *   `identity_unavailable`  auth cannot answer (down, 5xx, 429, 401, 403, timeout, a body that breaks the contract, no Bearer):
 *                           FAIL CLOSED, the route answers 503. Never an allow, never a guess.
 *
 * Never cached (a deactivation must bite at once, like `requireIdentities`). Logs carry a closed reason, never an id, a name, an
 * email or a token. This module acts as nobody in Google: it only reads addresses that `CalendarAccess` later receives as
 * attendees, never as a subject.
 */

import { z } from "zod";
import { env } from "../lib/env";

const TIMEOUT_MS = 5_000;

export interface DirectoryDeps {
  /** Default: `AUTH_BASE_URL`. */
  readonly baseUrl?: string | undefined;
  /** Default: the global `fetch`, looked up per call so a spied global is honoured. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export type DirectoryOutcome =
  | { readonly status: "ok"; readonly emails: ReadonlyMap<string, string> }
  | { readonly status: "inactive"; readonly ids: readonly string[] }
  | { readonly status: "identity_unavailable" };

/** Only what the resolver reads; every other member is ignored. An entry that breaks it breaks the contract. */
const rosterEntry = z.object({ id: z.string().min(1), email: z.string().min(3) });
const roster = z.object({ users: z.array(z.unknown()) });

const EMAIL = /^[^\s@]+@[^\s@]+$/;

/**
 * `ids` are Operai user ids (`participants[i].userId`). `authorization` is the caller's whole `Authorization` header value.
 * Duplicates are fine (one entry per distinct id comes back).
 */
export async function resolveParticipantEmails(
  authorization: string,
  ids: readonly string[],
  deps: DirectoryDeps = {},
): Promise<DirectoryOutcome> {
  const unavailable = (reason: string): DirectoryOutcome => {
    console.warn(`[calendar] directory unavailable reason=${reason}`);
    return { status: "identity_unavailable" };
  };

  const distinct = [...new Set(ids)];
  // Nothing to resolve: no call, nothing to fail.
  if (distinct.length === 0) return { status: "ok", emails: new Map() };

  // The caller's token travels with this request and is only ever forwarded as a Bearer.
  if (!/^Bearer \S+$/.test(authorization)) return unavailable("no_bearer");

  const baseUrl = (deps.baseUrl !== undefined ? deps.baseUrl : env.AUTH_BASE_URL)?.replace(/\/+$/, "");
  if (!baseUrl) return unavailable("not_configured");

  let res: Response;
  try {
    res = await (deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args)))(`${baseUrl}/authz/users/directory`, {
      method: "GET",
      headers: { Authorization: authorization, Accept: "application/json" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
      // The caller's token travels with this request: never let a redirect carry it elsewhere.
      redirect: "error",
    });
  } catch (error) {
    return unavailable(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "transport");
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    // 401 / 403 here mean our own caller check and auth's disagree; 429 and 5xx are an outage. None says "this person is inactive".
    return unavailable(`http_${res.status}`);
  }

  let users: unknown[];
  try {
    const parsed = roster.safeParse(await res.json());
    if (!parsed.success) return unavailable("malformed");
    users = parsed.data.users;
  } catch (error) {
    return unavailable(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "malformed");
  }

  const byId = new Map<string, string>();
  for (const raw of users) {
    const entry = rosterEntry.safeParse(raw);
    // An entry we cannot read is not a person we may skip: it could be the one asked about.
    if (!entry.success) return unavailable("malformed");
    const email = entry.data.email.trim().toLowerCase();
    if (!EMAIL.test(email)) return unavailable("malformed");
    byId.set(entry.data.id, email);
  }

  const emails = new Map<string, string>();
  const inactive: string[] = [];
  for (const id of distinct) {
    const email = byId.get(id);
    if (email === undefined) inactive.push(id);
    else emails.set(id, email);
  }
  return inactive.length > 0 ? { status: "inactive", ids: inactive } : { status: "ok", emails };
}

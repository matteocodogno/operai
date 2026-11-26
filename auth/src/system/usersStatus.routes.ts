/**
 * POST /system/users/status — is each of these users `active`, `deleted` or `unknown`? (specs/20261126-meeting-scheduling
 * T32; plan § Reminders, deactivation; § API contracts → auth; AC-10.1, AC-10.3, AC-6.6; ADR candidate C5.)
 *
 * WHY IT EXISTS: `auth` pushes nothing to resource servers on a soft delete (ADR 20260714-invitation-activation-hooks-soft-delete-lifecycle
 * point 3: "resource servers do nothing at delete time"), so meetings-api asks, every 20 minutes, about the creators of its
 * scheduled meetings and cancels the future ones of a deactivated person. The route is a STATUS-ONLY service read:
 *
 *   body   { ids: string[] }                       1..100 distinct-able ids, each 1..200 chars, nothing else
 *   200    { items: [{ id, status }] }             one item per DISTINCT requested id, in request order
 *
 * `status` is `active` (a user row with no `deletedAt`), `deleted` (a soft-deleted row: the row, its roles and accounts are
 * retained by design) or `unknown` (no row with that id; also what an id that never existed or was purged reads as). It
 * returns NO name, NO email, NO timestamp and NO other field, whatever the user's row holds. The id echoed is the one the
 * caller sent. Unlike `/system/users/contact` (where a soft-deleted user is the same 404 as an unknown one so a contact
 * lookup can never reveal a deactivation), THIS route's purpose is to tell the two apart: that is why it is a separate
 * route with its own scope and its own sub allowlist rather than an option on the contact route.
 * Reactivation is not handled here (AC-10.3): a user whose `deletedAt` is cleared simply reads `active` again.
 *
 * AUTH: a service JWT and nothing else, verified in process exactly as `userContact.routes.ts` does (RS256 pinned, issuer =
 * BETTER_AUTH_URL, `aud` = SERVICE_AUDIENCE so a user JWT fails, required exp/sub/aud/iss), plus BOTH of:
 *   - the scope `users.status.read` as a space-delimited entry, and
 *   - the `sub` on the allowlist {@link USERS_STATUS_ALLOWED_SUBS} (`system:meetings-api`): holding the scope in a token is not
 *     enough, so a misconfigured `SERVICE_CLIENTS` entry for another client cannot read the roster's status.
 * EVERY credential failure — no header, bad signature, expired, wrong aud/scope, a person's token, an allowlist miss —
 * answers the same frozen 401, byte for byte, and counts against the source address like any other invalid credential.
 *
 * ORDER (the rule of `systemRateLimits.ts`): verify the credential (no I/O, no count); invalid → the shared per-address
 * invalid count, then the 401 (or the one 429); valid → the verified service's own `usersStatus` allowance (60 per window),
 * then the one 429 or on; only then is the body read, and only a valid, in-allowance caller reaches validation (422) and the
 * database. A refused request reads no row.
 *
 * VALIDATION is 422 (plan § API contracts): an absent/empty/over-100 list, a non-string or empty or over-200-char id, an
 * unknown field. A body over the 4 KiB cap or malformed JSON is 400, as on the other /system routes. Nothing in an error
 * repeats a submitted value.
 *
 * LOGGING: one line per accepted call, `[system] users.status caller=<sub> ids=<n> deleted=<n>` — counts only, never an id.
 *
 * Every answer carries `Cache-Control: no-store`.
 */

import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { errors as joseErrors, jwtVerify } from "jose";
import { z } from "zod";
import { db } from "../lib/db";
import { env } from "../lib/env";
import { readJsonBody } from "./boundedBody";
import { SERVICE_SUB_PREFIX } from "./serviceClients";
import { callerAddress } from "./serviceToken.routes";
import type { SystemRateLimits } from "./systemRateLimits";
import { type GetServiceJwks, MAX_TOKEN_CHARS } from "./userContact.routes";

export const USERS_STATUS_SCOPE = "users.status.read";

/** The only principal that may ask. Adding a caller is a code change, reviewed, not an env edit. */
export const USERS_STATUS_ALLOWED_SUBS: readonly string[] = ["system:meetings-api"];

/** Most ids in one call (plan § API contracts → auth). */
export const USERS_STATUS_MAX_IDS = 100;

export type UserStatus = "active" | "deleted" | "unknown";

// ─── Schemas ──────────────────────────────────────────────────────────────────

const UsersStatusRequestSchema = z
  .object({ ids: z.array(z.string().min(1).max(200)).min(1).max(USERS_STATUS_MAX_IDS) })
  .strict();

const UsersStatusResponseSchema = z.object({
  items: z.array(z.object({ id: z.string(), status: z.enum(["active", "deleted", "unknown"]) })),
});

const ProblemJsonSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string(),
  instance: z.string(),
});

const ProblemJsonWithCodeSchema = ProblemJsonSchema.extend({ code: z.string() });

const postUsersStatusRoute = createRoute({
  method: "post",
  path: "/system/users/status",
  tags: ["System"],
  summary: "Status of users: active, deleted or unknown (meetings-api only)",
  description:
    "Service-to-service only: needs a service JWT (aud SERVICE_AUDIENCE) with scope users.status.read from system:meetings-api. " +
    "Answers { id, status } per requested id, status being active, deleted or unknown: no name, no email, nothing else.",
  request: { body: { content: { "application/json": { schema: UsersStatusRequestSchema } } } },
  responses: {
    200: { content: { "application/json": { schema: UsersStatusResponseSchema } }, description: "One item per distinct id" },
    400: { content: { "application/json": { schema: ProblemJsonSchema } }, description: "Malformed or oversized body" },
    401: {
      content: { "application/json": { schema: ProblemJsonSchema } },
      description: "Missing or invalid service credential (identical for every failure)",
    },
    422: {
      content: { "application/json": { schema: ProblemJsonSchema } },
      description: "ids is not 1..100 strings of 1..200 characters",
    },
    429: { content: { "application/json": { schema: ProblemJsonWithCodeSchema } }, description: "Rate limit exceeded" },
  },
});

/** The one 401 of this module: a constant, so it cannot depend on the request nor on which check failed. */
export const FROZEN_UNAUTHORIZED_BODY = Object.freeze({
  type: "https://httpstatuses.com/401",
  title: "Unauthorized",
  status: 401,
  detail: "Valid credentials are required",
  instance: "/system/users/status",
});

// ─── Router ──────────────────────────────────────────────────────────────────

export function createUsersStatusRouter(deps: { getJwks: GetServiceJwks; limits: SystemRateLimits }) {
  const { limits } = deps;

  /** The verified calling service, or `failure` (the jose error code when there is one, for the log line). */
  type Verdict = { valid: true; sub: string } | { valid: false; failure: string | null };

  async function verify(authorization: string | undefined): Promise<Verdict> {
    const audience = env.SERVICE_AUDIENCE;
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!audience || !token || token.length > MAX_TOKEN_CHARS) return { valid: false, failure: null };
    try {
      const { payload } = await jwtVerify(token, await deps.getJwks(), {
        issuer: env.BETTER_AUTH_URL,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub", "aud", "iss"],
      });
      const sub = payload.sub;
      const scope = payload["scope"];
      if (
        typeof sub !== "string" ||
        !sub.startsWith(SERVICE_SUB_PREFIX) ||
        !USERS_STATUS_ALLOWED_SUBS.includes(sub) ||
        typeof scope !== "string" ||
        !scope.split(" ").includes(USERS_STATUS_SCOPE)
      ) {
        return { valid: false, failure: null };
      }
      return { valid: true, sub };
    } catch (err) {
      // The jose error code only: nothing about the presented credential.
      const code = err instanceof joseErrors.JOSEError ? (err.code ?? err.constructor.name) : "JWT_VERIFY_FAILED";
      return { valid: false, failure: code };
    }
  }

  // Not `.openapi()`: its body validator would answer before any credential check or count. The route is registered
  // for the API document only; the handler below owns the whole order.
  const router = new OpenAPIHono();
  router.openAPIRegistry.registerPath(postUsersStatusRoute);

  router.post("/system/users/status", async (c) => {
    // 1. Verify the credential (no I/O, no count).
    const verdict = await verify(c.req.header("Authorization"));

    // 2. Exactly one count.
    if (!verdict.valid) {
      const source = callerAddress(c.req.header("X-Forwarded-For"));
      if (!limits.invalidCredentials.consume(source).allowed) {
        limits.logRefusal("invalid", "users/status", source);
        return limits.tooManyRequests(c);
      }
      if (verdict.failure !== null) console.warn("[system-jwt] verification failed:", verdict.failure);
      return c.body(JSON.stringify(FROZEN_UNAUTHORIZED_BODY), 401, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
    }
    if (!limits.usersStatus.consume(verdict.sub).allowed) {
      limits.logRefusal("allowance", "users/status", verdict.sub);
      return limits.tooManyRequests(c);
    }

    // 3. The request itself (reachable only with a valid credential inside its allowance).
    c.header("Cache-Control", "no-store");
    const body = await readJsonBody(c.req.raw);
    if (!body.ok) {
      return c.json(
        {
          type: "https://httpstatuses.com/400",
          title: "Bad Request",
          status: 400,
          detail: body.detail,
          instance: c.req.path,
        },
        400,
      );
    }
    const parsed = UsersStatusRequestSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json(
        {
          type: "https://httpstatuses.com/422",
          title: "Unprocessable Entity",
          status: 422,
          // Field names and rule text only: never echo the submitted values.
          // (An unknown field's message names the key the caller sent, so it is replaced by a fixed one.)
          detail: parsed.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.code === "unrecognized_keys" ? "Unknown field" : issue.message}`)
            .join("; "),
          instance: c.req.path,
        },
        422,
      );
    }

    // One item per DISTINCT id, in the order first asked. `deletedAt` is read to decide the status and never leaves.
    const ids = [...new Set(parsed.data.ids)];
    const rows = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, deletedAt: true } });
    const byId = new Map(rows.map((row) => [row.id, row.deletedAt === null ? "active" : "deleted"] as const));
    const items = ids.map((id) => ({ id, status: (byId.get(id) ?? "unknown") satisfies UserStatus }));

    console.log(
      `[system] users.status caller=${verdict.sub} ids=${items.length} deleted=${items.filter((i) => i.status === "deleted").length}`,
    );
    return c.json({ items }, 200);
  });

  return router;
}

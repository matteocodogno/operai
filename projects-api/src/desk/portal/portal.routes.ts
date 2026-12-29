/**
 * The way in for a guest (specs/20261221-service-desk-portal T8; plan § API contracts, "portal API"): ask for a code, enter it,
 * sign out, who am I, and the default title, the one route that asks for no session and reads nothing. None takes an Operai
 * token. Mounted by src/index.ts with the portal's own CORS.
 */

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { db } from "../../lib/db";
import { env } from "../../lib/env";
import { commonErrors } from "../../lib/http";
import { problem, ProblemError, validationHook } from "../../lib/problem";
import { verifySourceLimiter } from "../../lib/rateLimiter";
import { sourceAddress } from "../../lib/sourceAddress";
import { withoutGuestData } from "../../lib/withoutGuestData";
import { GuestEmailSchema } from "../guestEmail";
import { guestDesks, PortalDeskSchema } from "./desks";
import { requireGuest } from "./gate";
import { jsonOnly, noStore } from "./http";
import { codePepper } from "./runtime";
import { expireSessionCookie, sessionToken, setSessionCookie, tokenHash } from "./session";
import { enterCode, floored, requestCode } from "./signIn";
import { portalTicketsRouter } from "./tickets.routes";
import { portalWritesRouter } from "./writes.routes";

export const portalRouter = new OpenAPIHono({ defaultHook: validationHook });

// Scoped to the portal's paths: an unscoped `use` here would be copied onto the whole app.
portalRouter.use("/portal/v1/*", noStore);
portalRouter.use("/portal/v1/*", jsonOnly);
// A desk's tickets, read (T11) and written (T12), mounted here so that they go through the two above.
portalRouter.route("/", portalTicketsRouter);
portalRouter.route("/", portalWritesRouter);

const emailField = GuestEmailSchema.openapi({ type: "string", format: "email", example: "guest@client.example" });
const json = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } }, required: true as const });

function pepperOrRefuse(): Buffer {
  const pepper = codePepper();
  if (!pepper) throw new ProblemError({ status: 503, code: "desk_unconfigured", detail: "Sign-in is not available" });
  return pepper;
}

const codeRoute = createRoute({
  method: "post",
  path: "/portal/v1/sign-in/code",
  tags: ["Portal"],
  summary: "Ask for a sign-in code",
  description: "Always 202, whether or not anything was sent.",
  security: [],
  request: { body: json(z.strictObject({ email: emailField })) },
  responses: {
    202: { description: "Received", content: { "application/json": { schema: z.object({ sent: z.literal(true) }) } } },
    ...commonErrors,
  },
});

portalRouter.openapi(codeRoute, async (c) => {
  const pepper = pepperOrRefuse();
  const { email } = c.req.valid("json");
  await floored(() => requestCode(pepper, email, sourceAddress(c)));
  return c.json({ sent: true as const }, 202);
});

const verifyRoute = createRoute({
  method: "post",
  path: "/portal/v1/sign-in/verify",
  tags: ["Portal"],
  summary: "Enter the code",
  security: [],
  request: { body: json(z.strictObject({ email: emailField, code: z.string().regex(/^[0-9]{8}$/, "Enter the 8 digits") })) },
  responses: {
    200: {
      description: "Signed in; the session cookie is set",
      content: { "application/json": { schema: z.object({ desks: z.array(PortalDeskSchema) }) } },
    },
    ...commonErrors,
  },
});

portalRouter.openapi(verifyRoute, async (c) => {
  const pepper = pepperOrRefuse();
  const { email, code } = c.req.valid("json");
  const budget = verifySourceLimiter.consume(sourceAddress(c));
  if (!budget.allowed) {
    console.warn("desk.sign_in_limited scope=verify_source");
    const res = problem({ status: 429, code: "too_many_requests", detail: "Too many attempts. Try again later." }, c.req.path);
    res.headers.set("Retry-After", String(Math.max(1, Math.ceil(budget.retryAfterMs / 1000))));
    return res as never;
  }
  return floored(async () => {
    const signedIn = await enterCode(pepper, email, code);
    if (!signedIn) {
      throw new ProblemError({ status: 401, code: "sign_in_failed", detail: "That code is not valid. Ask for a new one." });
    }
    const desks = await guestDesks(signedIn.guestId);
    setSessionCookie(c, signedIn.token);
    return c.json({ desks }, 200);
  });
});

const signOutRoute = createRoute({
  method: "post",
  path: "/portal/v1/sign-out",
  tags: ["Portal"],
  summary: "Sign out",
  security: [],
  responses: { 204: { description: "Signed out, with or without a session" }, ...commonErrors },
});

portalRouter.openapi(signOutRoute, async (c) => {
  const token = sessionToken(c);
  if (token) await withoutGuestData(() => db.guestSession.deleteMany({ where: { tokenHash: tokenHash(token) } }));
  expireSessionCookie(c);
  return c.body(null, 204);
});

// The default only, the same to everyone (US-10, AC-10.9, AC-10.11): a desk's own title is told by `/me` and `verify`.
const titleRoute = createRoute({
  method: "get",
  path: "/portal/v1/title",
  tags: ["Portal"],
  summary: "The default title, shown where no desk is",
  security: [],
  responses: {
    200: { description: "The title", content: { "application/json": { schema: z.object({ title: z.string() }) } } },
  },
});

portalRouter.openapi(titleRoute, (c) => c.json({ title: env.DESK_DEFAULT_TITLE }, 200));

const meRoute = createRoute({
  method: "get",
  path: "/portal/v1/me",
  tags: ["Portal"],
  summary: "The signed-in guest and their desks",
  security: [],
  middleware: [requireGuest] as const,
  responses: {
    200: {
      description: "The guest",
      content: { "application/json": { schema: z.object({ email: z.string(), desks: z.array(PortalDeskSchema) }) } },
    },
    ...commonErrors,
  },
});

portalRouter.openapi(meRoute, async (c) => {
  const { id, email } = c.get("guest");
  const desks = await guestDesks(id);
  if (desks.length === 0) {
    throw new ProblemError({ status: 403, code: "no_desk", detail: "You do not have access to a service desk" });
  }
  return c.json({ email, desks }, 200);
});

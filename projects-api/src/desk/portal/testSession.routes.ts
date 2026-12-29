/**
 * `POST /test/desk-session` (specs/20261221-service-desk-portal T8; plan § Environment): signs a listed guest in without a code,
 * for the e2e. src/index.ts mounts it only when `testSessionEnabled` says so; env.ts also refuses to start a production process
 * that asks for it. auth's pattern.
 */

import { Hono } from "hono";
import { z } from "@hono/zod-openapi";
import { db } from "../../lib/db";
import { problem } from "../../lib/problem";
import { withoutGuestData } from "../../lib/withoutGuestData";
import { GuestEmailSchema } from "../guestEmail";
import { eligibleGuest } from "./desks";
import { jsonOnly, noStore } from "./http";
import { newSession, setSessionCookie } from "./session";

export const testSessionEnabled = (settings: { readonly NODE_ENV: string; readonly ENABLE_TEST_AUTH: boolean }): boolean =>
  settings.ENABLE_TEST_AUTH && settings.NODE_ENV !== "production";

const Body = z.strictObject({ email: GuestEmailSchema });

export const testSessionRouter = new Hono();

testSessionRouter.post("/test/desk-session", noStore, jsonOnly, async (c) => {
  const body = Body.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return problem({ status: 400, code: "validation_failed", detail: "email: required" }, c.req.path);
  const guest = await eligibleGuest(body.data.email);
  if (!guest) return problem({ status: 404, code: "guest_not_listed", detail: "No such guest" }, c.req.path);
  const session = newSession(guest.id);
  await withoutGuestData(() => db.guestSession.create({ data: session.row }));
  setSessionCookie(c, session.token);
  return c.json({ ok: true }, 200);
});

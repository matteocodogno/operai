/**
 * A guest's session (specs/20261221-service-desk-portal T8; plan P2; ADR 20261221, the guest as a principal of projects-api):
 * 32 random bytes in a `__Host-` cookie, of which only the SHA-256 is stored; 24 hours from sign-in, never extended. It is not a
 * JWT and opens nothing outside `/portal/v1/*`.
 */

import { createHash, randomBytes } from "node:crypto";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { portalNow } from "./runtime";

export const SESSION_HOURS = 24;
const SESSION_SECONDS = SESSION_HOURS * 60 * 60;
const COOKIE = "desk_session";

/** `__Host-`: Secure, `Path=/`, no `Domain`, so no sibling or parent host can set or read it. */
const ATTRIBUTES = { prefix: "host", httpOnly: true, secure: true, sameSite: "Strict", path: "/" } as const;

export const tokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A new session: what to hand the browser, and the row to store. */
export function newSession(guestId: string) {
  const token = randomBytes(32).toString("base64url");
  const createdAt = portalNow();
  const expiresAt = new Date(createdAt.getTime() + SESSION_SECONDS * 1000);
  return { token, row: { tokenHash: tokenHash(token), guestId, createdAt, expiresAt } };
}

export const sessionToken = (c: Context): string | undefined => getCookie(c, COOKIE, "host") || undefined;

export const setSessionCookie = (c: Context, token: string): void =>
  setCookie(c, COOKIE, token, { ...ATTRIBUTES, maxAge: SESSION_SECONDS });

export const expireSessionCookie = (c: Context): void => setCookie(c, COOKIE, "", { ...ATTRIBUTES, maxAge: 0 });

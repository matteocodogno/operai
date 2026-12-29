/**
 * The guest's side of the test world (specs/20261221-service-desk-portal T8): desks and their lists straight in the database,
 * requests as the portal makes them, a whole sign-in, and the captured log. Import `./world` first: it sets the environment and
 * the fakes.
 */

import { spyOn } from "bun:test";
import { app, db, resetWorld, SERVICE_JWT } from "./world";
import { TEST_DESK_PORTAL_URL, TEST_NOTIFY_URL } from "./env";
import { notifyEmails } from "./notifyEmailFake";

const { createEmailSender, setEmailSenderForTests, settleDeskEmails } = await import("../lib/notifyEmail");
const { serviceTokens } = await import("../lib/serviceToken");
const { newSession } = await import("../desk/portal/session");

export { app, db, notifyEmails, settleDeskEmails, SERVICE_JWT, TEST_DESK_PORTAL_URL };

export async function resetPortalWorld(): Promise<void> {
  await resetWorld();
  setEmailSenderForTests(createEmailSender({ baseUrl: TEST_NOTIFY_URL, tokens: serviceTokens! }));
}

type State = "planned" | "active" | "on_hold" | "closed" | "cancelled";

export async function seedDesk(over: { name?: string; state?: State; active?: boolean } = {}) {
  const state = over.state ?? "active";
  const project = await db.project.create({
    data: {
      name: over.name ?? "Acme portal",
      type: "fixed_price",
      state,
      ...(state === "on_hold" ? { stateBeforeHold: "active" as const } : {}),
      entity: "welld_ch",
      companyId: "co-acme",
      projectManagerId: "user-pm-ch",
      createdById: "user-pm-ch",
    },
  });
  const desk = await db.serviceDesk.create({
    data: { projectId: project.id, active: over.active ?? true, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch" },
  });
  return { project, desk };
}

/** Puts an address on a desk's list: the one guest of that address, with an entry. */
export async function listGuest(deskId: string, email: string, over: { removed?: boolean } = {}) {
  const guest = (await db.deskGuest.findFirst({ where: { email } })) ?? (await db.deskGuest.create({ data: { email } }));
  await db.serviceDeskEntry.create({
    data: { deskId, guestId: guest.id, addedById: "user-pm-ch", removedAt: over.removed ? new Date() : null },
  });
  return guest;
}

export const removeEntry = (deskId: string, guestId: string) =>
  db.serviceDeskEntry.update({ where: { deskId_guestId: { deskId, guestId } }, data: { removedAt: new Date() } });

export interface PortalOptions {
  readonly body?: unknown;
  /** The raw body and its type, for requests that are not JSON objects. */
  readonly raw?: string;
  /** `null` sends no Content-Type. Default `application/json` on every non-GET. */
  readonly contentType?: string | null;
  readonly cookie?: string | null;
  readonly ip?: string;
  readonly origin?: string;
  readonly headers?: Record<string, string>;
}

export async function portal(method: string, path: string, options: PortalOptions = {}) {
  const headers: Record<string, string> = { "X-Real-IP": options.ip ?? "203.0.113.1", ...options.headers };
  const contentType = options.contentType === undefined ? "application/json" : options.contentType;
  if (method !== "GET" && method !== "OPTIONS" && contentType !== null) headers["Content-Type"] = contentType;
  if (options.cookie) headers["Cookie"] = options.cookie;
  if (options.origin) headers["Origin"] = options.origin;
  const body = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  const res = await app.request(path, { method, headers, ...(body === undefined ? {} : { body }) });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text, headers: res.headers, setCookie: res.headers.get("set-cookie") };
}

export const askCode = (email: string, options: PortalOptions = {}) =>
  portal("POST", "/portal/v1/sign-in/code", { ...options, body: { email } });

export const verify = (email: string, code: string, options: PortalOptions = {}) =>
  portal("POST", "/portal/v1/sign-in/verify", { ...options, body: { email, code } });

/** The code of the last email the fake notify-api accepted. */
export async function lastCode(): Promise<string> {
  await settleDeskEmails();
  const last = notifyEmails.sent.at(-1);
  if (!last) throw new Error("no code was sent");
  return last.data.code;
}

/** Another 8-digit code than `code`. */
export const wrongCode = (code: string) => String((Number(code) + 1) % 100_000_000).padStart(8, "0");

/** The `Cookie` header value a `Set-Cookie` asks the browser to send back. */
export const cookieOf = (setCookie: string | null): string => {
  if (!setCookie) throw new Error("no cookie was set");
  return setCookie.split(";")[0]!;
};

/** A session of a guest made straight in the database, for a test that is not about signing in; answers the cookie. */
export async function sessionFor(guestId: string): Promise<string> {
  const session = newSession(guestId);
  await db.guestSession.create({ data: session.row });
  return `__Host-desk_session=${session.token}`;
}

/** A whole sign-in of a listed guest; answers the cookie. */
export async function signIn(email: string, options: PortalOptions = {}): Promise<string> {
  await askCode(email, options);
  const res = await verify(email, await lastCode(), options);
  if (res.status !== 200) throw new Error(`sign-in answered ${res.status}`);
  return cookieOf(res.setCookie);
}

/** Every console line while `work` runs, as one string. */
export async function captureLogs<T>(work: () => Promise<T>): Promise<{ result: T; lines: string }> {
  const lines: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack} ${JSON.stringify(a)}` : typeof a === "string" ? a : Bun.inspect(a))).join(" "));
    }),
  );
  try {
    const result = await work();
    return { result, lines: lines.join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/**
 * Authorization matrix over the ASSEMBLED app (specs/20261104-meetings T42; AC-5.8, AC-5.3, AC-4.8,
 * AC-10.4): role × action, read from the app's own route table, so a route added without a row in
 * `test-support/matrixKit.ts` fails here. Each cell is a fresh world (a real meeting, its
 * transcript, summaries, conversation, templates) and the real route; the expectation is the 2xx the
 * action returns, or the plan's refusal: status AND code.
 *
 * Visibility comes before everything on a record route (a stranger gets the same 404 as for an id
 * that never existed), then `creator_only`, `frozen`, `meetings_access_required`. A capability
 * route refuses a caller without the grant with a 403 BEFORE it looks at any record.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createKit } from "./test-support/routeKit";
import { CALENDAR_ROWS, PERSONAS, PUBLIC_ROUTES, ROWS, SPECS, SYSTEM_ROUTES, WEBHOOK_ROUTES, kindsOf, rowName, seedWorld, type CalendarRow, type Cell, type Persona, type RouteRow, type World } from "./test-support/matrixKit";

const kit = await createKit();

// The calendar routes are 404 while the switch is off (featureSwitch.test.ts); this file walks the app with it ON, so the
// guard stacks of the new routes are what is under test. A dynamic import: no route module before createKit() has its mocks up.
const { setCalendarSwitchForTests } = await import("./calendar/featureSwitch");
beforeAll(() => setCalendarSwitchForTests(true));
afterAll(() => setCalendarSwitchForTests(null));

const registered = new Set(kit.app.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`));
const split = (route: string) => route.split(" ") as [string, string];

/** The row's request as `persona`; `missingMeeting` swaps the meeting's id for one that never existed. */
async function send(world: World, row: RouteRow, persona: Persona, missingMeeting = false) {
  const [method] = split(row.route);
  const path = missingMeeting ? row.path(world).replaceAll(world.m[kindsOf(row)[0]!]!, "no-such-meeting") : row.path(world);
  return kit.call(SPECS[persona].caller, method, path, row.body?.(world), row.headers);
}
const fire = async (row: RouteRow, persona: Persona) => {
  const world = await seedWorld(kit, persona, kindsOf(row));
  return { world, res: await send(world, row, persona) };
};

const is404 = (cell: Cell) => cell !== "ok" && cell[0] === 404;
const describeCell =(cell: Cell, row: RouteRow) => (cell === "ok" ? `${row.ok}` : `${cell[0]}${cell[1] ? ` ${cell[1]}` : ""}`);

describe("the matrix covers the real route table", () => {
  it("has a row for every route the app serves, and no row for one it does not", () => {
    const rowRoutes = new Set(ROWS.map((row) => row.route));
    const calendarRoutes = new Set(CALENDAR_ROWS.map((row) => row.route));
    const covered = (key: string) => PUBLIC_ROUTES.has(key) || SYSTEM_ROUTES.has(key) || WEBHOOK_ROUTES.has(key) || rowRoutes.has(key) || calendarRoutes.has(key);
    expect([...registered].filter((key) => !covered(key))).toEqual([]);
    expect([...rowRoutes, ...calendarRoutes, ...WEBHOOK_ROUTES].filter((key) => !registered.has(key))).toEqual([]);
    // One table per route: a route in both would be judged twice, by different rules.
    expect([...calendarRoutes].filter((key) => rowRoutes.has(key) || WEBHOOK_ROUTES.has(key))).toEqual([]);
  });

  it("the routes served without a token are exactly the pinned public ones, and each is mounted", () => {
    for (const key of PUBLIC_ROUTES) expect(registered.has(key)).toBe(true);
  });

  it("every route under /system is a pinned system route, and a system route is neither public nor a persona route", () => {
    expect([...registered].filter((key) => split(key)[1].startsWith("/system/") && !SYSTEM_ROUTES.has(key))).toEqual([]);
    for (const key of SYSTEM_ROUTES) {
      expect(registered.has(key), key).toBe(true);
      expect(PUBLIC_ROUTES.has(key), key).toBe(false);
      expect(
        ROWS.some((row) => row.route === key),
        key,
      ).toBe(false);
    }
  });

  it.each([...PUBLIC_ROUTES])("%s answers without a token", async (key) => {
    const [method, path] = split(key);
    await kit.reset();
    expect((await kit.call(null, method, path)).status).toBe(200);
  });

  it("every row gives every persona a cell, and anonymous is always 401", () => {
    for (const row of ROWS) {
      for (const persona of PERSONAS) expect(row.cells[persona], `${rowName(row)} / ${persona}`).toBeDefined();
      expect(row.cells.anonymous, rowName(row)).toEqual([401]);
    }
  });
});

describe("role × action", () => {
  it.each(ROWS.map((row) => [rowName(row), row] as const))("%s", async (_name, row) => {
    const wrong: string[] = [];
    for (const persona of PERSONAS) {
      const cell = row.cells[persona];
      const { res } = await fire(row, persona);
      const body = res.status === 204 ? null : ((await res.json().catch(() => null)) as { code?: string } | null);
      const status = cell === "ok" ? row.ok : cell[0];
      const code = cell === "ok" ? undefined : cell[1];
      if (res.status !== status || (code !== undefined && body?.code !== code)) {
        wrong.push(`${persona}: expected ${describeCell(cell, row)}, got ${res.status}${body?.code ? ` ${body.code}` : ""}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("not visible = nonexistent (AC-5.3, AC-4.8)", () => {
  const scoped = ROWS.filter((row) => row.meetingScoped);

  it.each(scoped.map((row) => [rowName(row), row] as const))("%s: the answer to a stranger is byte-identical to the answer for a missing id", async (_name, row) => {
    const wrong: string[] = [];
    for (const persona of ["outsider", "eraser"] as const) {
      if (!is404(row.cells[persona])) continue;
      // One world, two requests: the meeting that exists but may not be opened, and the id that never existed.
      const world = await seedWorld(kit, persona, kindsOf(row));
      const stranger = await send(world, row, persona);
      const missing = await send(world, row, persona, true);
      const strangerText = (await stranger.text()).replaceAll(world.m[kindsOf(row)[0]!]!, "MID");
      const missingText = (await missing.text()).replaceAll("no-such-meeting", "MID");
      if (stranger.status !== 404) wrong.push(`${persona}: got ${stranger.status}, expected 404`);
      if (stranger.status !== missing.status) wrong.push(`${persona}: status ${stranger.status} vs ${missing.status}`);
      if (strangerText !== missingText) wrong.push(`${persona}: body differs\n  stranger: ${strangerText}\n  missing:  ${missingText}`);
      if (stranger.headers.get("content-type") !== missing.headers.get("content-type")) wrong.push(`${persona}: content-type differs`);
    }
    expect(wrong).toEqual([]);
  });

  it("the matrix has strangers' cells to compare for the record routes", () => {
    expect(scoped.filter((row) => is404(row.cells.outsider)).length).toBeGreaterThan(20);
  });
});

describe("system routes serve a service credential and no person (specs/20261112-time-tracking T9, ADR 20261006-scoped-service-jwt-fourth-notify-caller)", () => {
  it.each([...SYSTEM_ROUTES])("%s: every persona's user token gets the anonymous caller's 401, byte for byte, even for a meeting it created or sits in", async (key) => {
    const [method, path] = split(key);
    const wrong: string[] = [];
    let anonymousBody: string | undefined;
    for (const persona of PERSONAS) {
      const world = await seedWorld(kit, persona, ["ready"]);
      const res = await kit.call(SPECS[persona].caller, method, `${path}?ids=${world.m.ready}`);
      const body = (await res.text()).replaceAll(world.m.ready!, "MID");
      if (persona === "anonymous") anonymousBody = body;
      if (res.status !== 401) wrong.push(`${persona}: got ${res.status}, expected 401`);
      if (anonymousBody !== undefined && body !== anonymousBody) wrong.push(`${persona}: body differs from the anonymous one`);
    }
    expect(wrong).toEqual([]);
    expect(JSON.parse(anonymousBody!)).toMatchObject({ status: 401 });
  });
});

// ─── The calendar routes (specs/20261126-meeting-scheduling T8; AC-1.8, AC-5.8, AC-8.1) ──────────────────────

const calendarSend = async (row: CalendarRow, persona: Persona) => {
  const world = await seedWorld(kit, persona, row.meeting ? [row.meeting] : []);
  return kit.call(SPECS[persona].caller, row.route.split(" ")[0]!, row.path(world), row.body?.(world), row.headers);
};

describe("the calendar routes, switch on: what the guard stack decides", () => {
  it("every row gives every persona a cell, and anonymous is always 401", () => {
    for (const row of CALENDAR_ROWS) {
      for (const persona of PERSONAS) expect(row.cells[persona], `${row.route} / ${persona}`).toBeDefined();
      expect(row.cells.anonymous, row.route).toEqual([401]);
    }
  });

  it.each(CALENDAR_ROWS.map((row) => [row.route, row] as const))("%s", async (_name, row) => {
    const wrong: string[] = [];
    for (const persona of PERSONAS) {
      const cell = row.cells[persona];
      const res = await calendarSend(row, persona);
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      const got = `${res.status}${body?.code ? ` ${body.code}` : ""}`;
      if (Array.isArray(cell)) {
        if (res.status !== cell[0] || (cell[1] !== undefined && body?.code !== cell[1])) wrong.push(`${persona}: expected ${cell.join(" ")}, got ${got}`);
      } else if (res.status === 401) {
        wrong.push(`${persona}: expected to pass authentication, got ${got}`);
      } else if (cell === "passes" && (res.status === 403 || res.status === 503)) {
        wrong.push(`${persona}: expected to pass the guard, got ${got}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each(CALENDAR_ROWS.map((row) => [row.route, row] as const))("%s: `auth` down fails closed or keeps serving, as pinned", async (_name, row) => {
    const world = await seedWorld(kit, "creator", row.meeting ? [row.meeting] : []);
    kit.setAuthDown(true);
    const res = await kit.call(SPECS.creator.caller, row.route.split(" ")[0]!, row.path(world), row.body?.(world), row.headers);
    if (row.outage === "unavailable") expect(res.status).toBe(503);
    else expect(res.status).not.toBe(503);
    kit.setAuthDown(false);
  });

  it("the user routes refuse a caller without meetings:access with the same 403 for every one of them", async () => {
    const bodies = new Set<string>();
    for (const row of CALENDAR_ROWS.filter((r) => r.kind === "user")) {
      const world = await seedWorld(kit, "outsiderNoAccess", []);
      const res = await kit.call(SPECS.outsiderNoAccess.caller, row.route.split(" ")[0]!, row.path(world), row.body?.(world), row.headers);
      expect(res.status, row.route).toBe(403);
      const body = (await res.json()) as { code: string; instance: string };
      expect(body.code).toBe("meetings_access_required");
      bodies.add(body.code);
    }
    expect(bodies.size).toBe(1);
  });
});

describe("the webhook, switch on (AC-5.8)", () => {
  const [method, path] = [...WEBHOOK_ROUTES][0]!.split(" ") as [string, string];

  it("is reachable without Operai authentication, and is not behind the JWT middleware", async () => {
    await kit.reset();
    const res = await kit.call(null, method, path, undefined, { "X-Goog-Channel-ID": "c", "X-Goog-Channel-Token": "t", "X-Goog-Resource-State": "exists" });
    expect([401, 403, 404, 413]).not.toContain(res.status);
  });

  it("is reachable with a garbage Authorization header too: the header is never read", async () => {
    const res = await kit.app.request(path, { method, headers: { Authorization: "Bearer not-a-jwt" } });
    expect([401, 403, 404, 413]).not.toContain(res.status);
  });

  it("answers 413 above 1 KiB, whether or not Content-Length is declared, and lets exactly 1 KiB through", async () => {
    const big = "x".repeat(2048);
    const undeclared = await kit.app.request(path, { method, body: big });
    expect(undeclared.status).toBe(413);
    const declared = await kit.app.request(path, { method, body: big, headers: { "Content-Length": "2048" } });
    expect(declared.status).toBe(413);
    // A lying Content-Length does not hide a large body.
    const lying = await kit.app.request(path, { method, body: big, headers: { "Content-Length": "10" } });
    expect(lying.status).toBe(413);
    const edge = await kit.app.request(path, { method, body: "x".repeat(1024) });
    expect(edge.status).not.toBe(413);
    const empty = await kit.app.request(path, { method });
    expect(empty.status).not.toBe(413);
  });

  it("is not a persona route: a user token changes nothing", async () => {
    await seedWorld(kit, "creator", []);
    const res = await kit.call(SPECS.creator.caller, method, path);
    expect([401, 403, 404, 413]).not.toContain(res.status);
  });
});

describe("CORS (plan § API contracts)", () => {
  it("a preflight lists Idempotency-Key and If-None-Match, next to the headers it already allowed", async () => {
    const res = await kit.app.request("/meetings/schedule", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "idempotency-key,if-none-match,if-match,content-type,authorization",
      },
    });
    const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase().split(",").map((h) => h.trim());
    for (const header of ["idempotency-key", "if-none-match", "if-match", "content-type", "authorization", "accept-language"]) {
      expect(allowed, header).toContain(header);
    }
  });
});

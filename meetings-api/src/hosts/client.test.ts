import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as client from "./client";
import { invitees, resolve, sendNotice } from "./client";
import type { HostDefinition, HostNotice } from "./registry";
import type { ServiceTokenProvider } from "../lib/serviceToken";
import { startFakeHost } from "../test-support/fakeHost";

const fake = startFakeHost();
const [widget, gadget] = fake.definitions as [HostDefinition, HostDefinition];
afterAll(() => fake.stop());

let logged: string[];
let errSpy: ReturnType<typeof spyOn>;
let warnSpy: ReturnType<typeof spyOn>;
beforeEach(() => {
  fake.reset();
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  errSpy = spyOn(console, "error").mockImplementation(capture);
  warnSpy = spyOn(console, "warn").mockImplementation(capture);
});
afterEach(() => {
  errSpy.mockRestore();
  warnSpy.mockRestore();
});

const AUTH = "Bearer caller-jwt";

// ─── The module's whole surface ──────────────────────────────────────────────

describe("the client module (AC-11.10: a host is called for these three things only)", () => {
  // `RESOLVE_TIMEOUT_MS` and `RESOLVE_BATCH` are numbers, not a way to call a host: projects-api's and hours-api's cross-package tests read them
  // (specs/20261126-teams plan D16, R13 b). They are the two constants; the callable surface is resolve, invitees and sendNotice.
  it("exports only resolve, invitees and sendNotice as functions, and the two constants (the timeout and the batch size)", () => {
    expect(Object.keys(client).sort()).toEqual(["RESOLVE_BATCH", "RESOLVE_TIMEOUT_MS", "invitees", "resolve", "sendNotice"]);
    expect(Object.entries(client).filter(([, value]) => typeof value === "function").map(([name]) => name).sort()).toEqual(["invitees", "resolve", "sendNotice"]);

  });

  it("declares no other value export in its source (static assertion)", () => {
    const source = readFileSync(join(import.meta.dir, "client.ts"), "utf8");
    const valueExports = [...source.matchAll(/^export\s+(?!type\b|interface\b)(.*)$/gm)].map((m) => m[1]!.trim());
    expect(valueExports.map((line) => line.replace(/\(.*$/, "").trim())).toEqual([
      "const RESOLVE_TIMEOUT_MS = 2_000;",
      "const RESOLVE_BATCH = 25;",
      "async function resolve",
      "async function invitees",
      "async function sendNotice",
    ]);

  });
});

// ─── resolve ─────────────────────────────────────────────────────────────────

describe("resolve", () => {
  it("answers open, closed and missing, with title, href and hostVisible only for open", async () => {
    fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
    fake.setEntity("widget", "w2", { title: "Hidden", href: "/testhost/widgets/w2", state: "closed" });
    const result = await resolve(widget, AUTH, ["w1", "w2", "w3"]);
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;
    expect(result.entities.get("w1")).toEqual({ state: "open", title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
    expect(result.entities.get("w2")).toEqual({ state: "closed" });
    expect(result.entities.get("w3")).toEqual({ state: "missing" });
  });

  it("forwards the caller's Authorization header verbatim and names the entity type", async () => {
    fake.setEntity("widget", "w1", { title: "T", href: "/x" });
    await resolve(widget, AUTH, ["w1"]);
    expect(fake.resolves).toHaveLength(1);
    expect(fake.resolves[0]).toMatchObject({
      path: "/testhost/meeting-host/v1/resolve",
      authorization: AUTH,
      body: { entityType: "widget", ids: ["w1"] },
    });
  });

  it("batches at most 25 ids per call and merges the answers", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `w${i}`);
    for (const id of ids) fake.setEntity("widget", id, { title: id, href: `/w/${id}` });
    const result = await resolve(widget, AUTH, ids);
    expect(fake.resolves.map((r) => r.body.ids.length)).toEqual([25, 25, 10]);
    expect(result.state === "ok" && result.entities.size).toBe(60);
  });

  it("asks once for a repeated id", async () => {
    fake.setEntity("widget", "w1", { title: "T", href: "/x" });
    await resolve(widget, AUTH, ["w1", "w1", "w1"]);
    expect(fake.resolves[0]!.body.ids).toEqual(["w1"]);
  });

  it("makes no call for no ids", async () => {
    const result = await resolve(widget, AUTH, []);
    expect(result).toEqual({ state: "ok", entities: new Map() });
    expect(fake.resolves).toHaveLength(0);
  });

  it("is unavailable when ANY batch fails: a partial answer is not an answer", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `w${i}`);
    for (const id of ids) fake.setEntity("widget", id, { title: id, href: "/x" });
    let calls = 0;
    const real = fetch;
    const spy = spyOn(globalThis, "fetch").mockImplementation(((url: unknown, init?: RequestInit) =>
      ++calls === 2 ? Promise.resolve(new Response(null, { status: 503 })) : real(url as string, init)) as unknown as typeof fetch);
    try {
      expect((await resolve(widget, AUTH, ids)).state).toBe("unavailable");
    } finally {
      spy.mockRestore();
    }
  });

  for (const status of [500, 502, 503, 401, 403, 404, 422]) {
    it(`maps a ${status} to unavailable`, async () => {
      fake.mode.resolve = { status };
      expect((await resolve(widget, AUTH, ["w1"])).state).toBe("unavailable");
    });
  }

  it("maps a timeout to unavailable", async () => {
    fake.mode.resolve = { delayMs: 400 };
    const started = Date.now();
    expect((await resolve(widget, AUTH, ["w1"], { timeoutMs: 100 })).state).toBe("unavailable");
    expect(Date.now() - started).toBeLessThan(380);
  });

  it("maps a transport error to unavailable", async () => {
    const dead = { ...widget, baseUrl: "http://127.0.0.1:1" };
    expect((await resolve(dead, AUTH, ["w1"])).state).toBe("unavailable");
  });

  it("maps a malformed body to unavailable", async () => {
    fake.mode.resolve = { malformed: true };
    expect((await resolve(widget, AUTH, ["w1"])).state).toBe("unavailable");
  });

  describe("a body that breaks the contract", () => {
    const answer = (body: unknown, status = 200) => {
      const spy = spyOn(globalThis, "fetch").mockResolvedValue(
        typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status }),
      );
      return spy;
    };
    const cases: [string, unknown][] = [
      ["not JSON", "<html>oops</html>"],
      ["no items", {}],
      ["items is not an array", { items: {} }],
      ["an unknown state", { items: [{ id: "w1", state: "maybe" }] }],
      ["an item without an id", { items: [{ state: "closed" }] }],
      ["a title that is not a string", { items: [{ id: "w1", state: "open", title: 5, href: "/x" }] }],
      ["an absolute href", { items: [{ id: "w1", state: "open", title: "T", href: "https://evil.example/x" }] }],
      ["a protocol-relative href", { items: [{ id: "w1", state: "open", title: "T", href: "//evil.example/x" }] }],
      ["a script href", { items: [{ id: "w1", state: "open", title: "T", href: "javascript:alert(1)" }] }],
      ["an open item with no title or href", { items: [{ id: "w1", state: "open" }] }],
      ["a missing answer for an id that was asked", { items: [] }],
    ];
    for (const [name, body] of cases) {
      it(`is unavailable for ${name}`, async () => {
        const spy = answer(body);
        try {
          expect((await resolve(widget, AUTH, ["w1"])).state).toBe("unavailable");
        } finally {
          spy.mockRestore();
        }
      });
    }

    it("ignores an answer about an id that was not asked", async () => {
      const spy = answer({ items: [{ id: "w1", state: "closed" }, { id: "intruder", state: "open", title: "T", href: "/x" }] });
      try {
        const result = await resolve(widget, AUTH, ["w1"]);
        expect(result.state === "ok" && [...result.entities.keys()]).toEqual(["w1"]);
      } finally {
        spy.mockRestore();
      }
    });

    it("drops title, href and hostVisible that a host sends for a closed entity", async () => {
      const spy = answer({ items: [{ id: "w1", state: "closed", title: "Leaked", href: "/x", hostVisible: true }] });
      try {
        const result = await resolve(widget, AUTH, ["w1"]);
        expect(result.state === "ok" && result.entities.get("w1")).toEqual({ state: "closed" });
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("does not follow a redirect: the caller's token would travel with it", async () => {
    let redirect: string | undefined;
    const spy = spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
      redirect = init?.redirect;
      throw new TypeError("redirect");
    }) as unknown as typeof fetch);
    try {
      expect((await resolve(widget, AUTH, ["w1"])).state).toBe("unavailable");
    } finally {
      spy.mockRestore();
    }
    expect(redirect).toBe("error");
  });

  it("never throws and logs no title, id or token", async () => {
    fake.mode.resolve = { status: 500 };
    await resolve(widget, "Bearer token-secret-value", ["CANARY-ENTITY-ID"]);
    const text = logged.join("\n");
    expect(text).not.toContain("token-secret-value");
    expect(text).not.toContain("CANARY-ENTITY-ID");
  });
});

// ─── invitees (T11: AC-2.2, AC-2.3, AC-6.8) ─────────────────────────────────

describe("invitees", () => {
  // A project-like host and a company-like one on the same fake (different prefixes), plus the fake's gadget (no invitees).
  const project: HostDefinition = { ...widget, app: "projects", entityType: "project", baseUrl: `${fake.url}/projects`, notices: false };
  const company: HostDefinition = { ...widget, app: "crm", entityType: "company", baseUrl: `${fake.url}/crm` };
  const registry = (...hosts: HostDefinition[]) => ({ get: (app: string, type: string) => hosts.find((h) => h.app === app && h.entityType === type) });
  const via = (entityId = "c1", app = "crm", entityType = "company") => ({ state: "via" as const, host: { app, entityType, entityId } });
  const acme = { state: "ok" as const, organisation: "Acme", contacts: [{ id: "k1", name: "Ada", email: "ada@acme.test" }] };

  it("posts { entityType, id } with the caller's Authorization verbatim and returns ok", async () => {
    fake.setEntity("company", "c1", { title: "Acme", href: "/crm/companies/c1", invitees: acme });
    expect(await invitees(company, AUTH, "c1", { registry: registry(company) })).toEqual(acme);
    expect(fake.invitees).toEqual([{ path: "/crm/meeting-host/v1/invitees", authorization: AUTH, body: { entityType: "company", id: "c1" } }]);
  });

  it("passes none, closed and missing through", async () => {
    fake.setEntity("company", "none", { title: "A", href: "/x" });
    fake.setEntity("company", "shut", { title: "B", href: "/x", state: "closed" });
    expect(await invitees(company, AUTH, "none")).toEqual({ state: "none" });
    expect(await invitees(company, AUTH, "shut")).toEqual({ state: "closed" });
    expect(await invitees(company, AUTH, "ghost")).toEqual({ state: "missing" });
  });

  it("makes no call to a host registered without `invitees`", async () => {
    expect(await invitees(gadget, AUTH, "g1")).toEqual({ state: "none" });
    expect(fake.requests).toEqual([]);
  });

  it("follows ONE via, as the caller, to a registered host with invitees, and returns its answer", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    fake.setEntity("company", "c1", { title: "Acme", href: "/x", invitees: acme });
    expect(await invitees(project, AUTH, "p1", { registry: registry(project, company) })).toEqual(acme);
    expect(fake.invitees.map((i) => [i.path, i.authorization, i.body])).toEqual([
      ["/projects/meeting-host/v1/invitees", AUTH, { entityType: "project", id: "p1" }],
      ["/crm/meeting-host/v1/invitees", AUTH, { entityType: "company", id: "c1" }],
    ]);
  });

  it("never forwards a contact id to the second host", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    fake.setEntity("company", "c1", { title: "Acme", href: "/x", invitees: acme });
    await invitees(project, AUTH, "p1", { registry: registry(project, company) });
    expect(Object.keys(fake.invitees[1]!.body).sort()).toEqual(["entityType", "id"]);
  });

  it("a second via is none (never a loop), after exactly two calls", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    fake.setEntity("company", "c1", { title: "Acme", href: "/x", invitees: via("c2") });
    expect(await invitees(project, AUTH, "p1", { registry: registry(project, company) })).toEqual({ state: "none" });
    expect(fake.invitees).toHaveLength(2);
  });

  it("a via to an unregistered host is none, with no second call", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    expect(await invitees(project, AUTH, "p1", { registry: registry(project) })).toEqual({ state: "none" });
    expect(fake.invitees).toHaveLength(1);
  });

  it("a via to a host registered without invitees is none, with no second call", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("g1", "quiethost", "gadget") });
    expect(await invitees(project, AUTH, "p1", { registry: registry(project, gadget) })).toEqual({ state: "none" });
    expect(fake.invitees).toHaveLength(1);
    expect(fake.requests.filter((r) => r.includes("/quiethost/"))).toEqual([]);
  });

  it("the second host's none, closed and missing are none (the caller cannot read the company: A6)", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    fake.setEntity("project", "p2", { title: "P", href: "/x", invitees: via("c2") });
    fake.setEntity("project", "p3", { title: "P", href: "/x", invitees: via("c3") });
    fake.setEntity("company", "c1", { title: "A", href: "/x" });
    fake.setEntity("company", "c2", { title: "A", href: "/x", state: "closed" });
    for (const id of ["p1", "p2", "p3"]) expect(await invitees(project, AUTH, id, { registry: registry(project, company) })).toEqual({ state: "none" });
  });

  it("an outage of the second host is unavailable, not none", async () => {
    fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    const dead: HostDefinition = { ...company, baseUrl: "http://127.0.0.1:1" };
    expect(await invitees(project, AUTH, "p1", { registry: registry(project, dead) })).toEqual({ state: "unavailable" });
  });

  it("5xx, malformed, timeout and transport errors are unavailable", async () => {
    fake.setEntity("company", "c1", { title: "A", href: "/x", invitees: acme });
    fake.mode.invitees = { status: 503 };
    expect(await invitees(company, AUTH, "c1")).toEqual({ state: "unavailable" });
    fake.mode.invitees = { malformed: true };
    expect(await invitees(company, AUTH, "c1")).toEqual({ state: "unavailable" });
    fake.mode.invitees = { delayMs: 200 };
    expect(await invitees(company, AUTH, "c1", { timeoutMs: 30 })).toEqual({ state: "unavailable" });
    expect(await invitees({ ...company, baseUrl: "http://127.0.0.1:1" }, AUTH, "c1")).toEqual({ state: "unavailable" });
  });

  it("more than 200 contacts breaks the contract: unavailable", async () => {
    const contacts = Array.from({ length: 201 }, (_, i) => ({ id: `k${i}`, name: `N${i}`, email: `n${i}@acme.test` }));
    fake.setEntity("company", "c1", { title: "A", href: "/x", invitees: { state: "ok", organisation: "Acme", contacts } });
    expect(await invitees(company, AUTH, "c1")).toEqual({ state: "unavailable" });
    fake.setEntity("company", "c2", { title: "A", href: "/x", invitees: { state: "ok", organisation: "Acme", contacts: contacts.slice(0, 200) } });
    expect((await invitees(company, AUTH, "c2")).state).toBe("ok");
  });

  it("does not follow a redirect: the caller's token would travel with it", async () => {
    let redirect: string | undefined;
    const spy = spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
      redirect = init?.redirect;
      throw new TypeError("redirect");
    }) as unknown as typeof fetch);
    try {
      expect((await invitees(company, AUTH, "c1")).state).toBe("unavailable");
    } finally {
      spy.mockRestore();
    }
    expect(redirect).toBe("error");
  });

  it("never throws and logs no id, token or contact", async () => {
    fake.setEntity("company", "CANARY-ID", { title: "A", href: "/x", invitees: { state: "ok", organisation: "Acme", contacts: Array.from({ length: 201 }, (_, i) => ({ id: `CANARY-K${i}`, name: "N", email: "canary@acme.test" })) } });
    await invitees(company, "Bearer token-secret-value", "CANARY-ID");
    fake.mode.invitees = { status: 500 };
    await invitees(company, "Bearer token-secret-value", "CANARY-ID");
    const text = logged.join("\n");
    expect(logged.length).toBeGreaterThan(0);
    for (const secret of ["token-secret-value", "CANARY", "canary@"]) expect(text).not.toContain(secret);
  });
});

// ─── sendNotice ──────────────────────────────────────────────────────────────

function tokens(issued: string[] = ["svc-1", "svc-2"]) {
  const invalidated: string[] = [];
  let n = 0;
  const provider: ServiceTokenProvider = {
    async getToken() {
      return issued[Math.min(n++, issued.length - 1)]!;
    },
    invalidate(token) {
      invalidated.push(token);
    },
  };
  return { provider, invalidated };
}

const notice = (overrides: Partial<HostNotice> = {}): HostNotice => ({
  noticeId: crypto.randomUUID(),
  seq: 1,
  event: "linked",
  meeting: { id: "m1", title: "Kickoff", startsAt: "2026-11-04T09:00:00.000Z", creatorId: "user-1" },
  entity: { type: "widget", id: "w1" },
  ...overrides,
});

describe("sendNotice", () => {
  beforeEach(() => fake.setEntity("widget", "w1", { title: "Widget", href: "/x" }));

  it("posts the strict body with the service token and reports delivered", async () => {
    const n = notice();
    const result = await sendNotice(widget, n, tokens().provider);
    expect(result).toEqual({ state: "delivered", applied: true });
    expect(fake.notices).toHaveLength(1);
    expect(fake.notices[0]).toMatchObject({ path: "/testhost/system/meeting-host/v1/notices", authorization: "Bearer svc-1" });
    expect(fake.notices[0]!.body).toEqual(n as unknown as Record<string, unknown>);
    expect(Object.keys(fake.notices[0]!.body).sort()).toEqual(["entity", "event", "meeting", "noticeId", "seq"]);
  });

  it("sends title and startsAt as null for unlinked and deleted, verbatim", async () => {
    for (const event of ["unlinked", "deleted"] as const) {
      const n = notice({ event, seq: event === "unlinked" ? 2 : 3, meeting: { id: "m1", title: null, startsAt: null, creatorId: "user-1" } });
      expect(await sendNotice(widget, n, tokens().provider)).toEqual({ state: "delivered", applied: true });
      expect((fake.notices.at(-1)!.body["meeting"] as Record<string, unknown>)["title"]).toBeNull();
    }
  });

  it("a duplicate or reordered notice is delivered with applied: false (AC-14.9)", async () => {
    await sendNotice(widget, notice({ seq: 5 }), tokens().provider);
    expect(await sendNotice(widget, notice({ seq: 4 }), tokens().provider)).toEqual({ state: "delivered", applied: false });
  });

  it("an unknown entity is a PERMANENT failure", async () => {
    const result = await sendNotice(widget, notice({ entity: { type: "widget", id: "gone" } }), tokens().provider);
    expect(result).toEqual({ state: "failed", permanent: true, code: "entity_not_found" });
  });

  it("a 422 that is not entity_not_found means the body itself is refused: PERMANENT, retrying cannot fix it", async () => {
    fake.mode.notices = { status: 422 };
    expect(await sendNotice(widget, notice(), tokens().provider)).toEqual({ state: "failed", permanent: true, code: "rejected" });
  });

  it("a 403 (a scope an operator can still grant) stays retryable", async () => {
    fake.mode.notices = { status: 403 };
    expect(await sendNotice(widget, notice(), tokens().provider)).toEqual({ state: "failed", permanent: false, code: "rejected" });
  });

  for (const status of [500, 502, 503]) {
    it(`a ${status} is a transient failure`, async () => {
      fake.mode.notices = { status };
      expect(await sendNotice(widget, notice(), tokens().provider)).toEqual({ state: "failed", permanent: false, code: "unavailable" });
    });
  }

  it("a timeout is a transient failure (the awaited attempt is bounded)", async () => {
    fake.mode.notices = { delayMs: 400 };
    const started = Date.now();
    const result = await sendNotice(widget, notice(), tokens().provider, { timeoutMs: 100 });
    expect(result).toEqual({ state: "failed", permanent: false, code: "timeout" });
    expect(Date.now() - started).toBeLessThan(380);
  });

  it("a malformed 200 is a transient failure", async () => {
    fake.mode.notices = { malformed: true };
    expect(await sendNotice(widget, notice(), tokens().provider)).toEqual({ state: "failed", permanent: false, code: "malformed" });
  });

  it("a transport error is a transient failure", async () => {
    const dead = { ...widget, baseUrl: "http://127.0.0.1:1" };
    expect(await sendNotice(dead, notice(), tokens().provider)).toEqual({ state: "failed", permanent: false, code: "unavailable" });
  });

  it("on one 401 drops the cached token and retries once with a fresh one", async () => {
    const t = tokens();
    let first = true;
    const real = fetch;
    const spy = spyOn(globalThis, "fetch").mockImplementation(((url: unknown, init?: RequestInit) => {
      if (first) {
        first = false;
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      return real(url as string, init);
    }) as unknown as typeof fetch);
    try {
      expect(await sendNotice(widget, notice(), t.provider)).toEqual({ state: "delivered", applied: true });
    } finally {
      spy.mockRestore();
    }
    expect(t.invalidated).toEqual(["svc-1"]);
    expect(fake.notices[0]!.authorization).toBe("Bearer svc-2");
  });

  it("a second 401 is a transient failure, not a loop", async () => {
    fake.mode.notices = { status: 401 };
    const t = tokens();
    expect(await sendNotice(widget, notice(), t.provider)).toEqual({ state: "failed", permanent: false, code: "unauthorized" });
    expect(fake.notices).toHaveLength(2);
  });

  it("sends nothing to a host that takes no notices, and says so permanently", async () => {
    const result = await sendNotice(gadget, notice({ entity: { type: "gadget", id: "g1" } }), tokens().provider);
    expect(result).toEqual({ state: "failed", permanent: true, code: "notices_not_supported" });
    expect(fake.quietNoticeAttempts).toHaveLength(0);
  });

  it("without a service-token provider it fails transiently, without a request", async () => {
    expect(await sendNotice(widget, notice(), null)).toEqual({ state: "failed", permanent: false, code: "unavailable" });
    expect(fake.notices).toHaveLength(0);
  });

  it("when the token cannot be minted it fails transiently", async () => {
    const broken: ServiceTokenProvider = {
      async getToken() {
        throw new Error("auth /system/service-token responded with HTTP 401");
      },
      invalidate() {},
    };
    expect(await sendNotice(widget, notice(), broken)).toEqual({ state: "failed", permanent: false, code: "unavailable" });
  });

  it("never throws, and logs neither the title nor the token", async () => {
    fake.mode.notices = { status: 500 };
    await sendNotice(widget, notice({ meeting: { id: "m1", title: "CANARY-TITLE", startsAt: null, creatorId: "u" } }), tokens(["svc-secret-value"]).provider);
    const text = logged.join("\n");
    expect(text).not.toContain("CANARY-TITLE");
    expect(text).not.toContain("svc-secret-value");
  });
});

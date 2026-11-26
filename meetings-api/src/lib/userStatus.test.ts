import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "./env";
import type { ServiceTokenProvider } from "./serviceToken";
import { USERS_STATUS_SCOPE, USER_STATUS_BATCH, fetchUserStatuses, setUserStatusDepsForTests } from "./userStatus";
import { fakeUsersStatusToken, startFakeUserStatus } from "../test-support/testAuth";

// AC-10.1 (specs/20261126-meeting-scheduling T28; plan.md § Reminders, deactivation; ADR candidate C5): auth's `POST /system/users/status` as
// meetings-api asks it. The auth side is a fake on 127.0.0.1 that checks what the contract says (sub, scope, 1..100 ids). Only `deleted` is
// ever acted on, so every doubtful answer must read as not deleted.

const auth = startFakeUserStatus();
afterAll(async () => {
  await auth.stop();
  setUserStatusDepsForTests(null);
});

let logged: string[];
let spies: ReturnType<typeof spyOn>[];
let invalidated: string[];
const tokens = (scope?: string): ServiceTokenProvider => ({
  async getToken() {
    return fakeUsersStatusToken(scope === undefined ? {} : { scope });
  },
  invalidate(token) {
    invalidated.push(token);
  },
});

beforeEach(() => {
  auth.reset();
  invalidated = [];
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  spies = [spyOn(console, "warn").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture), spyOn(console, "log").mockImplementation(capture)];
  setUserStatusDepsForTests({ baseUrl: auth.url, tokens: tokens() });
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

const ids = (n: number, prefix = "u") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe("what is asked", () => {
  it("one POST to /system/users/status with a service token whose scope is exactly users.status.read, sub system:meetings-api, and a body of ids only", async () => {
    auth.setStatus("ann", "deleted");
    auth.setStatus("bob", "active");
    const answer = await fetchUserStatuses(["ann", "bob"]);
    expect(answer.complete).toBe(true);
    expect(answer.failure).toBeNull();
    expect([...answer.statuses]).toEqual([["ann", "deleted"], ["bob", "active"]]);
    expect(auth.calls).toHaveLength(1);
    expect(auth.calls[0]).toMatchObject({ method: "POST", path: "/system/users/status", sub: "system:meetings-api", scope: "users.status.read", ids: ["ann", "bob"], status: 200 });
    expect(USERS_STATUS_SCOPE).toBe("users.status.read");
  });

  it("the default address is AUTH_BASE_URL + /system/users/status; the request refuses redirects (the token travels with it) and sends nothing but { ids }", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    setUserStatusDepsForTests({
      tokens: tokens(),
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return Response.json({ items: [{ id: "ann", status: "active" }] });
      }) as unknown as typeof fetch,
    });
    await fetchUserStatuses(["ann"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`${env.AUTH_BASE_URL.replace(/\/+$/, "")}/system/users/status`);
    expect(seen[0]!.init.redirect).toBe("error");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ ids: ["ann"] });
    expect(Object.keys(seen[0]!.init.headers as Record<string, string>).sort()).toEqual(["Accept", "Authorization", "Content-Type"]);
  });

  it("batches of 100: 250 ids (one repeated) make three requests of 100, 100 and 50, one after the other", async () => {
    const all = [...ids(249), "u0"];
    const answer = await fetchUserStatuses(all);
    expect(USER_STATUS_BATCH).toBe(100);
    expect(auth.calls.map((c) => c.ids?.length)).toEqual([100, 100, 49]);
    expect(answer.statuses.size).toBe(249);
    expect(answer.complete).toBe(true);
  });

  it("exactly 100 ids is one request; no id is no request", async () => {
    await fetchUserStatuses(ids(100));
    expect(auth.calls).toHaveLength(1);
    expect((await fetchUserStatuses([])).complete).toBe(true);
    expect(auth.calls).toHaveLength(1);
  });

  it("a token without the scope is refused by auth (403): the batch is unavailable as `rejected` and nothing is read from it", async () => {
    setUserStatusDepsForTests({ baseUrl: auth.url, tokens: tokens("notifications.push host-notices.send") });
    auth.setStatus("ann", "deleted");
    const answer = await fetchUserStatuses(["ann"]);
    expect(answer).toMatchObject({ complete: false, failure: "rejected" });
    expect(answer.statuses.size).toBe(0);
    expect(auth.calls[0]!.status).toBe(403);
  });
});

describe("what an answer may mean (only `deleted` acts)", () => {
  it("an id auth does not mention reads `unknown`; an item for an id nobody asked about is ignored", async () => {
    setUserStatusDepsForTests({
      baseUrl: "http://auth.invalid",
      tokens: tokens(),
      fetchImpl: (async () => Response.json({ items: [{ id: "ann", status: "deleted" }, { id: "stranger", status: "deleted" }] })) as unknown as typeof fetch,
    });
    const answer = await fetchUserStatuses(["ann", "bob"]);
    expect([...answer.statuses]).toEqual([["ann", "deleted"], ["bob", "unknown"]]);
  });

  it("a status outside the three makes the whole batch malformed: nothing from it is used, even the valid items", async () => {
    setUserStatusDepsForTests({
      baseUrl: "http://auth.invalid",
      tokens: tokens(),
      fetchImpl: (async () => Response.json({ items: [{ id: "ann", status: "deleted" }, { id: "bob", status: "suspended" }] })) as unknown as typeof fetch,
    });
    const answer = await fetchUserStatuses(["ann", "bob"]);
    expect(answer).toMatchObject({ complete: false, failure: "malformed" });
    expect(answer.statuses.size).toBe(0);
  });

  it.each([
    ["items is not an array", { items: "nope" }],
    ["no items", {}],
    ["an item without a string id", { items: [{ id: 5, status: "deleted" }] }],
    ["an item that is null", { items: [null] }],
  ])("%s: malformed", async (_name, body) => {
    setUserStatusDepsForTests({ baseUrl: "http://auth.invalid", tokens: tokens(), fetchImpl: (async () => Response.json(body)) as unknown as typeof fetch });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "malformed" });
  });

  it("a body that is not JSON is malformed", async () => {
    setUserStatusDepsForTests({ baseUrl: "http://auth.invalid", tokens: tokens(), fetchImpl: (async () => new Response("<html>")) as unknown as typeof fetch });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "malformed" });
  });
});

describe("when auth cannot answer", () => {
  it("5xx: unavailable; 429: rate_limited; other 4xx: rejected", async () => {
    auth.mode = "down";
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "unavailable" });
    auth.mode = "rate_limited";
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "rate_limited" });
    setUserStatusDepsForTests({ baseUrl: "http://auth.invalid", tokens: tokens(), fetchImpl: (async () => new Response(null, { status: 422 })) as unknown as typeof fetch });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "rejected" });
  });

  it("the first failing batch stops the rest (a rate limit is not hammered) and what was answered before it is returned", async () => {
    let n = 0;
    setUserStatusDepsForTests({
      baseUrl: "http://auth.invalid",
      tokens: tokens(),
      fetchImpl: (async (_url: string, init: RequestInit) => {
        n++;
        if (n === 2) return new Response(null, { status: 429 });
        const asked = (JSON.parse(String(init.body)) as { ids: string[] }).ids;
        return Response.json({ items: asked.map((id) => ({ id, status: "deleted" })) });
      }) as unknown as typeof fetch,
    });
    const answer = await fetchUserStatuses(ids(250));
    expect(n).toBe(2);
    expect(answer).toMatchObject({ complete: false, failure: "rate_limited" });
    expect(answer.statuses.size).toBe(100);
    expect(answer.statuses.get("u0")).toBe("deleted");
    expect(answer.statuses.has("u100")).toBe(false);
  });

  it("a 401 retries once with a fresh token (the cached one is invalidated); a second 401 is unauthorized", async () => {
    auth.mode = "unauthorized_once";
    auth.setStatus("ann", "deleted");
    expect((await fetchUserStatuses(["ann"])).statuses.get("ann")).toBe("deleted");
    expect(invalidated).toHaveLength(1);
    expect(auth.calls.map((c) => c.status)).toEqual([401, 200]);

    setUserStatusDepsForTests({ baseUrl: "http://auth.invalid", tokens: tokens(), fetchImpl: (async () => new Response(null, { status: 401 })) as unknown as typeof fetch });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "unauthorized" });
  });

  it("no credential configured: no request at all", async () => {
    setUserStatusDepsForTests({ baseUrl: auth.url, tokens: null });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "no_credential" });
    expect(auth.calls).toHaveLength(0);
  });

  it("the token exchange failing, the network failing and a timeout never throw", async () => {
    setUserStatusDepsForTests({
      baseUrl: auth.url,
      tokens: {
        async getToken() {
          throw new Error("auth /system/service-token responded with HTTP 503");
        },
        invalidate() {},
      },
    });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "unavailable" });
    setUserStatusDepsForTests({
      baseUrl: "http://auth.invalid",
      tokens: tokens(),
      fetchImpl: (async () => {
        throw new DOMException("t", "TimeoutError");
      }) as unknown as typeof fetch,
    });
    expect(await fetchUserStatuses(["ann"])).toMatchObject({ complete: false, failure: "timeout" });
  });

  it("logs a closed code only: never an id, a token or auth's text", async () => {
    auth.mode = "down";
    await fetchUserStatuses(["secret-user-id"]);
    const text = logged.join("\n");
    expect(text).toContain("code=unavailable");
    expect(text).not.toContain("secret-user-id");
    expect(text).not.toContain(fakeUsersStatusToken());
  });
});

describe("the source", () => {
  it("names one route and no other scope; the shared service-token copy is not touched", () => {
    const code = readFileSync(join(import.meta.dir, "userStatus.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect([...code.matchAll(/"\/system\/[^"]*"/g)].map((m) => m[0])).toEqual(['"/system/users/status"']);
    expect(code).not.toMatch(/emails\.send|notifications\.push|host-notices\.send|task-meetings\.write/);
  });
});

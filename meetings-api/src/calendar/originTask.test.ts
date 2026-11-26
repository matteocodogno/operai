import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { env } from "../lib/env";
import type { HostReference } from "../hosts/reference";
import { fakeServiceToken, startFakeActivities } from "../test-support/fakeActivities";
import { hostOfTask, verifyOriginTask } from "./originTask";

// AC-1.2 (specs/20261126-meeting-scheduling T13): the origin task is verified AS THE CALLER, its host is derived and must be the
// request's, and every defect fails closed. The fake activities-api is the only server reached.

const fake = startFakeActivities();
afterAll(() => fake.stop());

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  fake.reset();
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

const DEAL: HostReference = { app: "crm", entityType: "deal", entityId: "deal-1" };
const COMPANY: HostReference = { app: "crm", entityType: "company", entityId: "co-1" };
const PROJECT: HostReference = { app: "projects", entityType: "project", entityId: "pr-1" };

const AUTH = `Bearer ${fakeServiceToken({ sub: "user-1", scope: "" })}`;
const verify = (taskId: string, host: HostReference, authorization = AUTH, deps: Parameters<typeof verifyOriginTask>[3] = {}) =>
  verifyOriginTask(taskId, host, authorization, { baseUrl: fake.url, ...deps });

const refusal = (status: number, code: string) => ({ name: "ProblemError", status, code });

describe("the host is derived from the task", () => {
  it("a pre-sales task with a deal is hosted by the deal", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" }, company: { id: "co-1" } });
    expect(await verify("t1", DEAL)).toEqual(DEAL);
  });

  it("a pre-sales task with only a company is hosted by the company", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", company: { id: "co-1" } });
    expect(await verify("t1", COMPANY)).toEqual(COMPANY);
  });

  it("an operational task is hosted by its project", async () => {
    fake.setTask({ id: "t1", kind: "operational", project: { id: "pr-1" } });
    expect(await verify("t1", PROJECT)).toEqual(PROJECT);
  });

  it("the deal wins over the company: naming the company of a deal's task is a mismatch", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" }, company: { id: "co-1" } });
    await expect(verify("t1", COMPANY)).rejects.toMatchObject(refusal(422, "origin_task_host_mismatch"));
  });

  it("hostOfTask is the same pure rule", () => {
    expect(hostOfTask({ kind: "pre_sales", deal: { id: "d" }, company: { id: "c" }, project: { id: "p" } })).toEqual({ app: "crm", entityType: "deal", entityId: "d" });
    expect(hostOfTask({ kind: "operational", deal: { id: "d" }, company: { id: "c" }, project: { id: "p" } })).toEqual({ app: "projects", entityType: "project", entityId: "p" });
    expect(hostOfTask({ kind: "operational", company: { id: "c" } })).toBeNull();
    expect(hostOfTask({ kind: "pre_sales", project: { id: "p" } })).toBeNull();
  });
});

describe("refusals", () => {
  it.each([
    ["another deal", { app: "crm", entityType: "deal", entityId: "deal-2" }],
    ["the project instead", PROJECT],
    ["the company instead", COMPANY],
    ["the right id under another app", { app: "projects", entityType: "deal", entityId: "deal-1" }],
  ] as const)("a request host that is %s → origin_task_host_mismatch", async (_name, host) => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" } });
    await expect(verify("t1", host)).rejects.toMatchObject(refusal(422, "origin_task_host_mismatch"));
  });

  it("a task with no parent → origin_task_without_parent, whatever host the request names", async () => {
    fake.setTask({ id: "pre", kind: "pre_sales" });
    fake.setTask({ id: "ops", kind: "operational", company: { id: "co-1" } });
    for (const host of [DEAL, COMPANY, PROJECT]) {
      await expect(verify("pre", host)).rejects.toMatchObject(refusal(422, "origin_task_without_parent"));
      await expect(verify("ops", host)).rejects.toMatchObject(refusal(422, "origin_task_without_parent"));
    }
  });

  it("an unknown task (404) → origin_task_not_found", async () => {
    await expect(verify("nope", DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
  });

  it("a task the caller cannot open is the identical answer to a missing one", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" }, hiddenFor: ["user-1"] });
    const thrown = async (taskId: string) => {
      try {
        await verify(taskId, DEAL);
      } catch (error) {
        const e = error as { status: number; code: string; message: string; extras: unknown };
        return { status: e.status, code: e.code, message: e.message, extras: e.extras };
      }
      throw new Error("expected a refusal");
    };
    const hidden = await thrown("t1");
    expect(hidden).toMatchObject({ status: 422, code: "origin_task_not_found" });
    expect(hidden).toEqual(await thrown("nope"));
    // another caller still sees it: the check is per caller, nothing is cached
    expect(await verify("t1", DEAL, `Bearer ${fakeServiceToken({ sub: "user-2", scope: "" })}`)).toEqual(DEAL);
  });

  it.each([400, 403, 404, 410, 422])("an activities-api %i is a task the caller cannot open", async (status) => {
    fake.mode.activity = { status };
    await expect(verify("t1", DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
  });

  it.each(["note", "call", "meeting", "email"] as const)("an activity of type %s is not a task → origin_task_not_found", async (type) => {
    fake.setTask({ id: "a1", kind: "pre_sales", type, deal: { id: "deal-1" } });
    await expect(verify("a1", DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
  });

  it("an id the column could not hold is not found, with no call", async () => {
    await expect(verify("x".repeat(65), DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
    await expect(verify("", DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
    expect(fake.reads).toHaveLength(0);
  });

  it("an id is one path segment: a traversal reaches no other route", async () => {
    await expect(verify("../system/v1/x", DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
    expect(fake.reads.map((r) => r.path)).toEqual(["/activities/..%2Fsystem%2Fv1%2Fx"]);
  });
});

describe("activities-api cannot answer: fail closed, never an allow", () => {
  const unavailable = refusal(503, "activities_unavailable");

  it.each([500, 502, 503, 504, 429, 401])("HTTP %i → activities_unavailable", async (status) => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" } });
    fake.mode.activity = { status };
    await expect(verify("t1", DEAL)).rejects.toMatchObject(unavailable);
  });

  it("a timeout → activities_unavailable", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" } });
    fake.mode.activity = { delayMs: 400 };
    await expect(verify("t1", DEAL, AUTH, { timeoutMs: 50 })).rejects.toMatchObject(unavailable);
  });

  it("a server that is not there → activities_unavailable", async () => {
    const dead = startFakeActivities();
    const url = dead.url;
    await dead.stop();
    await expect(verifyOriginTask("t1", DEAL, AUTH, { baseUrl: url })).rejects.toMatchObject(unavailable);
  });

  it("a body that breaks the contract → activities_unavailable", async () => {
    fake.mode.activity = { malformed: true };
    await expect(verify("t1", DEAL)).rejects.toMatchObject(unavailable);
  });

  it("an answer about another activity than the one asked → activities_unavailable", async () => {
    fake.setTask({ id: "other", kind: "pre_sales", deal: { id: "deal-1" } });
    const swapped = (async () => Response.json({ id: "other", kind: "pre_sales", type: "task", deal: { id: "deal-1" } })) as unknown as typeof fetch;
    await expect(verify("t1", DEAL, AUTH, { fetchImpl: swapped })).rejects.toMatchObject(unavailable);
  });

  it("a redirect is not followed (the caller's token would travel on) → activities_unavailable", async () => {
    fake.mode.activity = { redirect: true };
    await expect(verify("t1", DEAL)).rejects.toMatchObject(unavailable);
  });

  it("no ACTIVITIES_API_URL → activities_unavailable, no call", async () => {
    await expect(verifyOriginTask("t1", DEAL, AUTH, { baseUrl: "" })).rejects.toMatchObject(unavailable);
    expect(fake.reads).toHaveLength(0);
  });

  it("logs a closed reason and never the task id or the token", async () => {
    fake.mode.activity = { status: 500 };
    await verify("secret-task-id", DEAL).catch(() => {});
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("origin task unavailable");
    expect(logged).not.toContain("secret-task-id");
    expect(logged).not.toContain(AUTH.slice(7));
  });
});

describe("as the caller", () => {
  it("forwards the caller's Bearer verbatim, GET /activities/{taskId}", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" } });
    await verify("t1", DEAL);
    expect(fake.reads).toEqual([{ path: "/activities/t1", authorization: AUTH, sub: "user-1" }]);
  });

  it("asks every time (nothing cached): a task the caller lost sight of is refused the second time", async () => {
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" } });
    await verify("t1", DEAL);
    fake.setTask({ id: "t1", kind: "pre_sales", deal: { id: "deal-1" }, hiddenFor: ["user-1"] });
    await expect(verify("t1", DEAL)).rejects.toMatchObject(refusal(422, "origin_task_not_found"));
    expect(fake.reads).toHaveLength(2);
  });

  it("by default asks ACTIVITIES_API_URL, through the global fetch", async () => {
    const calls: string[] = [];
    const spy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return Response.json({ id: "t1", kind: "operational", type: "task", project: { id: "pr-1" } });
    }) as unknown as typeof fetch);
    try {
      expect(await verifyOriginTask("t1", PROJECT, AUTH)).toEqual(PROJECT);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toEqual([`${env.ACTIVITIES_API_URL!.replace(/\/+$/, "")}/activities/t1`]);
  });
});

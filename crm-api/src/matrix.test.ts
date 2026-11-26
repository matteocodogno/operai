/**
 * Authorization matrix over the ASSEMBLED app (specs/20261101-crm AC-5.1): every
 * route the app serves, except `/health` and the API docs, refuses a missing
 * token with 401 and a caller without `crm:access` with 403 — before any
 * validation or lookup. The route list is read from the app's own table, so a
 * route added without the guard fails here. A `/system` route takes a service
 * credential only (ADR 20261105-estimai-closes-the-estimate-crm-follows): every user token there is a 401.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { app, call, resetWorld } from "./test-support/world";

beforeEach(resetWorld);

// `GET /system/companies` (specs/20261103-projects), `GET /system/deals` and `GET /system/contacts` (specs/20261103-projects-handoff)
// are guarded by a scoped SERVICE credential, not by user capabilities; their own 401 matrices
// live in src/system/companies.routes.test.ts, src/system/deals.routes.test.ts and
// src/system/contacts.routes.test.ts.
const PUBLIC = new Set([
  "GET /health",
  "GET /openapi.json",
  "GET /docs",
  "GET /system/companies",
  "GET /system/deals",
  "GET /system/contacts",
]);

// The meeting-host contract (specs/20261104-meetings, ADR 20261104-meeting-host-contract-resolve-and-notices) is the one deliberate exception to "403 without
// crm:access": `resolve` answers a caller without it `closed`/`missing` (a 200), and `notices` is no
// user route at all (a scoped service JWT, 401 for everything else). Each exception is asserted
// below by name instead of by the generic rule, and the list is pinned, so another route cannot
// hide here.
const HOST_CONTRACT = new Set([
  "POST /meeting-host/v1/resolve",
  "POST /system/meeting-host/v1/notices",
  // specs/20261126-meeting-scheduling T36: same shape as resolve, a 200 `closed` without crm:access.
  "POST /meeting-host/v1/invitees",
  // specs/20261110-activities T4: same shape as the meeting-host resolve — `reader:false` (a 200) without crm:access.
  "POST /activity-host/v1/resolve",
]);

const routes = [
  ...new Set(
    app.routes
      .filter((route) => route.method !== "ALL")
      .map((route) => `${route.method} ${route.path}`),
  ),
].filter((key) => !PUBLIC.has(key) && !HOST_CONTRACT.has(key));
const allRoutes = [...new Set(app.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`))];
const isSystem = (key: string) => key.split(" ")[1]!.startsWith("/system/");
const userRoutes = routes.filter((key) => !isSystem(key));
const systemRoutes = routes.filter(isSystem);

const concrete = (path: string) => path.replace(/:[a-zA-Z]+/g, "some-id");

describe("authorization matrix", () => {
  it("covers the routes of every group", () => {
    for (const expected of [
      "GET /scope",
      "POST /companies",
      "DELETE /contacts/:id",
      "GET /pipeline",
      // specs/20261102-crm-offer-document
      "GET /offer-templates",
      "GET /offer-templates/:id",
      "POST /offer-templates",
      "POST /offer-templates/:id/duplicate",
      "PUT /offer-templates/:id",
      "POST /offer-templates/:id/archive",
      "POST /offer-templates/:id/restore",
      "GET /deals/:id/offers/draft",
      "POST /entity-profiles/:entity/letterhead",
      "POST /entity-profiles/:entity/letterhead/confirm",
      "GET /entity-profiles/:entity/letterhead",
      // specs/20261115-crm-offer-wizard
      "GET /deals/:id/offer-wizard/context",
      "GET /deals/:id/offer-draft",
      "GET /deals/:id/offer-draft/summary",
      "POST /deals/:id/offer-draft",
      "PUT /deals/:id/offer-draft",
      "DELETE /deals/:id/offer-draft",
      "POST /deals/:id/offer-draft/template",
      "POST /deals/:id/offer-draft/generate",
      // specs/20261101-crm-sales-flow AC-3.3
      "POST /system/estimate-notices",
    ]) {
      expect(routes).toContain(expected);
    }
  });

  it.each(systemRoutes)("%s: 401 without a token and for any user token", async (key) => {
    const [method, path] = key.split(" ") as [string, string];
    expect((await call(method, concrete(path), { as: null, body: {} })).status).toBe(401);
    expect((await call(method, concrete(path), { as: "admin", body: {} })).status).toBe(401);
  });

  it.each(userRoutes)("%s: 401 without a token, 403 without crm:access", async (key) => {
    const [method, path] = key.split(" ") as [string, string];
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    expect((await call(method, concrete(path), { as: null, body })).status).toBe(401);
    expect((await call(method, concrete(path), { as: "outsider", body, ifMatch: 1 })).status).toBe(403);
  });

  it("crm-api serves no /activities and no /tasks route any more: they are activities-api's (specs/20261110-activities T12)", async () => {
    expect(allRoutes.filter((key) => /^\w+ \/(activities|tasks)(\/|$)/.test(key))).toEqual([]);
    for (const [method, path] of [["GET", "/activities"], ["POST", "/activities"], ["GET", "/tasks"], ["PATCH", "/activities/some-id"], ["DELETE", "/activities/some-id"]] as const) {
      expect((await call(method, path, { as: "admin", body: method === "POST" ? {} : undefined })).status).toBe(404);
    }
    // The host contract activities-api asks is still served.
    expect(allRoutes).toContain("POST /activity-host/v1/resolve");
  });

  it("the host-contract exceptions are exactly the listed routes, and each is mounted", () => {
    for (const key of HOST_CONTRACT) expect(allRoutes).toContain(key);
    expect(allRoutes.filter((key) => key.includes("-host/"))).toHaveLength(HOST_CONTRACT.size);
  });

  it("POST /meeting-host/v1/resolve: 401 without a token, a 200 `closed` (not 403) without crm:access", async () => {
    const body = { entityType: "deal", ids: ["some-id"] };
    expect((await call("POST", "/meeting-host/v1/resolve", { as: null, body })).status).toBe(401);
    const res = await call("POST", "/meeting-host/v1/resolve", { as: "outsider", body });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ items: [{ id: "some-id", state: "missing" }] });
  });

  it("POST /meeting-host/v1/invitees: a user-JWT route, 401 without a token, a 200 `closed` (never a contact) without crm:access (T36)", async () => {
    const company = (await call("POST", "/companies", { as: "admin", body: { name: "Matrix Co", status: "prospect", entity: "welld_ch" } })).json;
    await call("POST", "/contacts", { as: "admin", body: { firstName: "Mia", lastName: "Rossi", email: "mia@matrix.test", companyId: company.id } });
    const body = { entityType: "company", id: company.id };
    expect((await call("POST", "/meeting-host/v1/invitees", { as: null, body })).status).toBe(401);
    const res = await call("POST", "/meeting-host/v1/invitees", { as: "outsider", body });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ state: "closed" });
    expect(JSON.stringify(res.json)).not.toContain("mia@matrix.test");
    // A service credential is no user JWT: the route takes the caller's own token only.
    expect((await call("POST", "/meeting-host/v1/invitees", { as: "admin", body, headers: { Authorization: "Bearer not-a-jwt" } })).status).toBe(401);
  });

  it("POST /activity-host/v1/resolve: 401 without a token, a 200 `reader:false` (not 403) without crm:access", async () => {
    const body = { entityType: "company", ids: ["some-id"] };
    expect((await call("POST", "/activity-host/v1/resolve", { as: null, body })).status).toBe(401);
    const res = await call("POST", "/activity-host/v1/resolve", { as: "outsider", body });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ reader: false, items: [], related: [], salesTeam: false });
  });

  it("POST /system/meeting-host/v1/notices: a service route, 401 for every user token, whatever the grants", async () => {
    const body = { noticeId: crypto.randomUUID(), seq: 1, event: "deleted", meeting: { id: "m", title: null, startsAt: null, creatorId: "u" }, entity: { type: "deal", id: "d" } };
    for (const as of [null, "outsider", "consultant", "admin"] as const) {
      expect((await call("POST", "/system/meeting-host/v1/notices", { as, body })).status).toBe(401);
    }
  });

  it("GET /scope reports deal entities and erase per persona", async () => {
    expect((await call("GET", "/scope", { as: "consultant" })).json).toEqual({ deal: [], canErase: false, financials: false, managesAll: false, letterheadService: false });
    expect((await call("GET", "/scope", { as: "salesCh" })).json).toEqual({ deal: ["welld_ch"], canErase: false, financials: true, managesAll: false, letterheadService: false });
    expect((await call("GET", "/scope", { as: "admin" })).json).toEqual({
      deal: ["welld_ch", "welld_it"],
      canErase: true,
      financials: true,
      managesAll: true,
      letterheadService: false,
    });
  });
});

/**
 * `POST /meeting-host/v1/invitees` (specs/20261126-meeting-scheduling T36; AC-2.2, AC-2.3, AC-2.6; PA-1): the contacts of a
 * deal's or a company's organisation that carry an email, answered as the caller. Contact data goes only to a caller who
 * can read the CRM; names and emails are copied by meetings-api, no contact link is kept (D11).
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { db } from "../lib/db";
import { setupTestAuth } from "../test-support/testAuth";
import { PERSONAS, app, call, makeCompany, makeContact, makeDeal, resetWorld, type PersonaName } from "../test-support/world";
import { MAX_INVITEES } from "./invitees.routes";

beforeEach(resetWorld);

const URL = "/meeting-host/v1/invitees";
const invitees = (as: PersonaName | null, entityType: string, id: string, extra: Record<string, unknown> = {}) =>
  call("POST", URL, { as, body: { entityType, id, ...extra } });

async function world() {
  const company = await makeCompany({ name: "Globex SA" });
  const withEmail = await makeContact(company.id, { firstName: "Zoe", lastName: "Abe", email: "zoe@globex.test" });
  const second = await makeContact(company.id, { firstName: "Al", lastName: "Zed", email: "al@globex.test" });
  const noEmail = await makeContact(company.id, { firstName: "Nora", lastName: "Mail" });
  const blankEmail = await makeContact(company.id, { firstName: "Bea", lastName: "Blank", email: "  " });
  const archived = await makeContact(company.id, { firstName: "Old", lastName: "Gone", email: "old@globex.test" });
  await db.contact.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
  const other = await makeCompany({ name: "Elsewhere" });
  const stranger = await makeContact(other.id, { firstName: "Str", lastName: "Anger", email: "stranger@else.test" });
  const loose = await makeContact(null, { firstName: "No", lastName: "Company", email: "loose@x.test" });
  return { company, withEmail, second, noEmail, blankEmail, archived, stranger, loose };
}

describe("a deal host (AC-2.2)", () => {
  it("answers its company's name and contacts with an email only, ordered by last name", async () => {
    const w = await world();
    const deal = await makeDeal(w.company.id);
    const res = await invitees("consultant", "deal", deal.id);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      state: "ok",
      organisation: "Globex SA",
      contacts: [
        { id: w.withEmail.id, name: "Zoe Abe", email: "zoe@globex.test" },
        { id: w.second.id, name: "Al Zed", email: "al@globex.test" },
      ],
    });
    const text = JSON.stringify(res.json);
    for (const absent of [w.noEmail.id, w.blankEmail.id, w.archived.id, w.stranger.id, w.loose.id, "old@globex.test", "stranger@else.test"]) {
      expect(text).not.toContain(absent);
    }
  });

  it("answers `missing` for an unknown deal", async () => {
    expect((await invitees("consultant", "deal", "nope")).json).toEqual({ state: "missing" });
  });
});

describe("a company host (AC-2.2)", () => {
  it("answers the same contacts as the deal of that company", async () => {
    const w = await world();
    const deal = await makeDeal(w.company.id);
    const fromCompany = await invitees("consultant", "company", w.company.id);
    expect(fromCompany.status).toBe(200);
    expect(fromCompany.json).toEqual((await invitees("consultant", "deal", deal.id)).json);
    expect(fromCompany.json.organisation).toBe("Globex SA");
    expect(fromCompany.json.contacts).toHaveLength(2);
  });

  it("a company with no contact with an email is `ok` with an empty list, not an error", async () => {
    const company = await makeCompany({ name: "Quiet" });
    await makeContact(company.id, {});
    expect((await invitees("consultant", "company", company.id)).json).toEqual({ state: "ok", organisation: "Quiet", contacts: [] });
  });

  it("answers `missing` for an unknown company, and an id of the other type is not found either", async () => {
    const w = await world();
    const deal = await makeDeal(w.company.id);
    expect((await invitees("consultant", "company", "nope")).json).toEqual({ state: "missing" });
    expect((await invitees("consultant", "company", deal.id)).json).toEqual({ state: "missing" });
    expect((await invitees("consultant", "deal", w.company.id)).json).toEqual({ state: "missing" });
  });

  it("carries at most 200 contacts (AC-2.2)", async () => {
    const company = await makeCompany({ name: "Big" });
    await db.contact.createMany({
      data: Array.from({ length: MAX_INVITEES + 5 }, (_, i) => ({
        companyId: company.id,
        firstName: "C",
        lastName: `L${String(i).padStart(4, "0")}`,
        email: `c${i}@big.test`,
        createdBy: "t",
        updatedBy: "t",
      })),
    });
    const res = await invitees("consultant", "company", company.id);
    expect(res.json.contacts).toHaveLength(200);
    expect(res.json.contacts[0].name).toBe("C L0000");
    expect(res.json.contacts[199].name).toBe("C L0199");
  });
});

describe("a caller without crm:access (A6, PA-1)", () => {
  it("gets `closed` for an existing deal or company and `missing` for an unknown one, never a name or an email", async () => {
    const w = await world();
    const deal = await makeDeal(w.company.id);
    for (const [type, id] of [["deal", deal.id], ["company", w.company.id]] as const) {
      const res = await invitees("outsider", type, id);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ state: "closed" });
    }
    expect((await invitees("outsider", "company", "nope")).json).toEqual({ state: "missing" });
    expect((await invitees("outsider", "deal", "nope")).json).toEqual({ state: "missing" });
  });

  it("stops answering contacts the moment the grant goes: a new perm_epoch is a fresh live resolve", async () => {
    const w = await world();
    expect((await invitees("consultant", "company", w.company.id)).json.state).toBe("ok");
    const harness = setupTestAuth();
    const subOf = (header: string) => (JSON.parse(Buffer.from(header.split(".")[1] ?? "", "base64url").toString("utf-8")) as { sub: string }).sub;
    try {
      harness.setResolve(async (header) => ({ sub: subOf(header), epoch: 1, permissions: [], entity: "welld_ch", jobTitle: null }));
      const token = await harness.signToken({ sub: PERSONAS.consultant.sub, email: "c@welld.test", permEpoch: 1 });
      const res = await app.request(URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ entityType: "company", id: w.company.id }),
      });
      expect(await res.json()).toEqual({ state: "closed" });
    } finally {
      harness.setResolve(async (header) => {
        const persona = Object.values(PERSONAS).find((p) => p.sub === subOf(header))!;
        return { sub: persona.sub, epoch: 0, permissions: persona.permissions, entity: persona.entity, jobTitle: null };
      });
    }
  });
});

describe("the request", () => {
  it("is 401 without a token", async () => {
    expect((await invitees(null, "company", "x")).status).toBe(401);
  });

  it("is strict: an unknown entity type, an extra key, an empty or missing id is a 422", async () => {
    expect((await invitees("consultant", "project", "x")).status).toBe(422);
    expect((await invitees("consultant", "deal", "x", { contactId: "c" })).status).toBe(422);
    expect((await invitees("consultant", "deal", "")).status).toBe(422);
    expect((await call("POST", URL, { as: "consultant", body: { entityType: "deal" } })).status).toBe(422);
  });

  it("changes nothing: no contact is written", async () => {
    const w = await world();
    const before = await db.contact.count();
    await invitees("admin", "company", w.company.id);
    expect(await db.contact.count()).toBe(before);
  });
});

// A meetings participant named near a meeting, or a participants route/column: what an erase would have to chase.
const PARTICIPANT_LINK = /meetings?[^\n]{0,60}participant|participant[^\n]{0,60}meeting|\/participants|meetingParticipant/i;

describe("no meetings participant path (AC-2.6, D11)", () => {
  it("nothing in crm-api source references a meetings participant", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
      });
    const root = join(import.meta.dir, "..");
    const offenders = walk(root).filter((file) => PARTICIPANT_LINK.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});

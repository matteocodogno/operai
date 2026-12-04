/**
 * Revision 2 of the T1 and T1+T3 seeds (2026-11-24: the cost line has its own field, VOCE_DI_COSTO): on the first read
 * after the deploy, a v2 row whose text is still revision 1 byte for byte takes the new text (version + 1, written by
 * the system); an edited row keeps its text and is marked decided, never looked at again; the other seeds and every
 * new insert carry their revision (ADR 20261115-seeded-content-upgraded-in-place-only-when-unedited).
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { call, db, resetWorld } from "../test-support/world";
import { firstV2Text } from "./wizardSeeds/revisions";
import { welldChItT1TextR2 } from "./wizardSeeds/revisions/welldChIt.T1.r2";
import { welldChItT1TextR3 } from "./wizardSeeds/revisions/welldChIt.T1.r3";
import { WELLD_CH_IT_V1, type WizardSeed } from "./wizardSeeds/welldChIt";

const SYSTEM = "system:crm-api";
const read = () => call("GET", "/offer-templates?entity=welld_ch&formats=wizard&includeArchived=true", { as: "admin" });
const seedOf = (code: string): WizardSeed => WELLD_CH_IT_V1.find((seed) => seed.code === code)!;
const rowOf = (seed: WizardSeed) => db.offerTemplate.findFirstOrThrow({ where: { entity: "welld_ch", seedKey: seed.seedKey } });

/** Every v2 seed as a database seeded before revision 2 holds it: revision-1 texts, no `seedRevision`. */
const storeBeforeRevision2 = (over: Partial<Record<string, Record<string, unknown>>> = {}) =>
  Promise.all(
    WELLD_CH_IT_V1.map((seed) =>
      db.offerTemplate.create({
        data: {
          entity: "welld_ch",
          format: "wizard",
          name: seed.name,
          language: "it",
          description: seed.description,
          uses: [...seed.uses],
          source: firstV2Text(seed),
          seedKey: seed.seedKey,
          createdBy: SYSTEM,
          updatedBy: SYSTEM,
          ...over[seed.code],
        },
      }),
    ),
  );

beforeEach(resetWorld);

describe("revision 2 of T1 and T1+T3", () => {
  it("the recorded revision-1 digest is the fixture's text, and only T1 and T1+T3 have a revision 2", () => {
    expect(WELLD_CH_IT_V1.filter((seed) => seed.revision > 1).map((seed) => seed.code)).toEqual(["T1", "T1+T3"]);
    for (const seed of WELLD_CH_IT_V1.filter((candidate) => candidate.revision > 1)) {
      expect(firstV2Text(seed)).not.toBe(seed.source);
      expect(seed.source).toContain("[VOCE_DI_COSTO]");
      expect(firstV2Text(seed)).not.toContain("VOCE_DI_COSTO");
    }
  });

  it("an untouched row takes the new text once, version + 1, by the system; the other seeds are left alone", async () => {
    const before = await storeBeforeRevision2();
    expect((await read()).status).toBe(200);
    for (const seed of WELLD_CH_IT_V1) {
      const was = before.find((row) => row.seedKey === seed.seedKey)!;
      const row = await rowOf(seed);
      if (seed.revision > 1) {
        expect(row.source, seed.code).toBe(seed.source);
        expect(row.version, seed.code).toBe(was.version + 1);
        expect(row.updatedBy).toBe(SYSTEM);
        expect(row.seedRevision).toBe(seed.revision);
      } else {
        expect(row.source, seed.code).toBe(was.source);
        expect(row.version, seed.code).toBe(was.version);
        expect(row.seedRevision).toBeNull();
      }
    }
    // A second read changes nothing.
    const t1 = await rowOf(seedOf("T1"));
    await read();
    expect((await rowOf(seedOf("T1"))).version).toBe(t1.version);
    expect(await db.offerTemplate.count({ where: { entity: "welld_ch", format: "wizard" } })).toBe(7);
  });

  it("an edited row keeps its text, version and timestamp, is marked once and never replaced afterwards", async () => {
    const edited = `${firstV2Text(seedOf("T1"))}\nUna riga aggiunta da una persona.\n`;
    await storeBeforeRevision2({ T1: { source: edited, updatedBy: "user-admin", version: 3 } });
    const was = await rowOf(seedOf("T1"));
    await read();
    const row = await rowOf(seedOf("T1"));
    expect({ source: row.source, version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt }).toEqual({
      source: edited,
      version: 3,
      updatedBy: "user-admin",
      updatedAt: was.updatedAt,
    });
    expect(row.seedRevision).toBe(seedOf("T1").revision);
    // The untouched T1+T3 still moved forward.
    expect((await rowOf(seedOf("T1+T3"))).source).toBe(seedOf("T1+T3").source);

    // Edited back to the old text by a person: decided already, so not replaced.
    await db.offerTemplate.update({ where: { id: row.id }, data: { source: firstV2Text(seedOf("T1")), version: 4 } });
    await read();
    expect((await rowOf(seedOf("T1"))).source).toBe(firstV2Text(seedOf("T1")));
  });

  it("a fresh seeding writes the current texts with their revision", async () => {
    await read();
    for (const seed of WELLD_CH_IT_V1) {
      const row = await rowOf(seed);
      expect(row.source, seed.code).toBe(seed.source);
      expect(row.seedRevision, seed.code).toBe(seed.revision);
    }
  });

  it("concurrent first reads revise each row exactly once", async () => {
    await storeBeforeRevision2();
    const results = await Promise.all(Array.from({ length: 5 }, () => read()));
    expect(results.every((res) => res.status === 200)).toBe(true);
    expect((await rowOf(seedOf("T1"))).version).toBe(2);
    expect((await rowOf(seedOf("T1+T3"))).version).toBe(2);
  });
});

describe("revision 3 of T1 (2026-12-04: no 'Voce a scelta del Cliente' block; an option is added in the wizard)", () => {
  const atRevision2 = async (source: string, over: Record<string, unknown> = {}) => {
    await read();
    const t1 = await rowOf(seedOf("T1"));
    await db.offerTemplate.update({ where: { id: t1.id }, data: { source, seedRevision: 2, ...over } });
    return rowOf(seedOf("T1"));
  };

  it("drops the block, its option line and its note, and the recorded revision-2 digest is the fixture's text", () => {
    const t1 = seedOf("T1");
    expect(t1.revision).toBeGreaterThanOrEqual(3);
    expect(welldChItT1TextR2).toContain("@@block voce_scelta");
    for (const gone of ["voce_scelta", "VOCE_A_SCELTA_DEL_CLIENTE", "barrare se desiderata"]) expect(t1.source).not.toContain(gone);
    expect(t1.previousRevisions.length).toBeGreaterThanOrEqual(2);
    expect(new Bun.CryptoHasher("sha256").update(welldChItT1TextR2).digest("hex")).toBe(t1.previousRevisions[1]!);
  });

  it("a row still at revision 2 and untouched takes the current revision, version + 1, by the system", async () => {
    const was = await atRevision2(welldChItT1TextR2);
    await read();
    const row = await rowOf(seedOf("T1"));
    expect(row.source).toBe(seedOf("T1").source);
    expect(row.version).toBe(was.version + 1);
    expect(row.updatedBy).toBe(SYSTEM);
    expect(row.seedRevision).toBe(seedOf("T1").revision);
  });

  it("a row at revision 2 that a person edited keeps its block and its text", async () => {
    const edited = `${welldChItT1TextR2}\nUna riga aggiunta da una persona.\n`;
    const was = await atRevision2(edited, { updatedBy: "user-admin" });
    await read();
    const row = await rowOf(seedOf("T1"));
    expect({ source: row.source, version: row.version, updatedBy: row.updatedBy }).toEqual({ source: edited, version: was.version, updatedBy: "user-admin" });
    expect(row.seedRevision).toBe(seedOf("T1").revision);
  });
});

describe("revision 4 of T1 (2026-12-04: Allegato A starts from the estimate's epics; man-days per item are a choice)", () => {
  const atRevision3 = async (source: string, over: Record<string, unknown> = {}) => {
    await read();
    const t1 = await rowOf(seedOf("T1"));
    await db.offerTemplate.update({ where: { id: t1.id }, data: { source, seedRevision: 3, ...over } });
    return rowOf(seedOf("T1"));
  };

  it("both annex tables take the estimate's epics, the estimates section is a block, and the revision-3 digest is the fixture's text", () => {
    const t1 = seedOf("T1");
    expect(t1.revision).toBe(4);
    expect(t1.source).toContain("@@block allegato_a_gg");
    expect(t1.source).toContain("source: epics\ndays: GG");
    expect(t1.source).not.toContain("@@OPT_START ?VOCE_DI_STIMA");
    expect(welldChItT1TextR3).toContain("@@OPT_START ?VOCE_DI_STIMA");
    expect(t1.previousRevisions).toHaveLength(3);
    expect(new Bun.CryptoHasher("sha256").update(welldChItT1TextR3).digest("hex")).toBe(t1.previousRevisions[2]!);
  });

  it("a row still at revision 3 and untouched takes revision 4, version + 1, by the system", async () => {
    const was = await atRevision3(welldChItT1TextR3);
    await read();
    const row = await rowOf(seedOf("T1"));
    expect(row.source).toBe(seedOf("T1").source);
    expect(row.version).toBe(was.version + 1);
    expect(row.updatedBy).toBe(SYSTEM);
    expect(row.seedRevision).toBe(4);
  });

  it("a row at revision 3 that a person edited keeps its text", async () => {
    const edited = `${welldChItT1TextR3}\nUna riga aggiunta da una persona.\n`;
    const was = await atRevision3(edited, { updatedBy: "user-admin" });
    await read();
    const row = await rowOf(seedOf("T1"));
    expect({ source: row.source, version: row.version, updatedBy: row.updatedBy }).toEqual({ source: edited, version: was.version, updatedBy: "user-admin" });
    expect(row.seedRevision).toBe(4);
  });
});

import { describe, expect, it } from "bun:test";
import { createWriteBudget, externalEmailsOf } from "./writeBudget";

// specs/20261126-meeting-scheduling T77 (plan amendment 6, F7): 10 per minute, 60 per hour and 200 distinct new external addresses per UTC
// day, per user, over the four scheduling writes together.

const at = (iso: string) => Date.parse(iso);

describe("windows", () => {
  it("allows 10 in a minute and refuses the 11th with the seconds to wait", () => {
    let now = at("2026-12-01T10:00:00Z");
    const budget = createWriteBudget({ now: () => now });
    for (let i = 0; i < 10; i++) {
      expect(budget.consume("u", []).allowed).toBe(true);
      now += 1000;
    }
    const refused = budget.consume("u", []);
    expect(refused).toEqual({ allowed: false, reason: "minute", retryAfterSeconds: 50 });
    now += 50_000;
    expect(budget.consume("u", []).allowed).toBe(true);
  });

  it("allows 60 in an hour and refuses the 61st", () => {
    let now = at("2026-12-01T10:00:00Z");
    const budget = createWriteBudget({ now: () => now });
    // 6 calls a minute apart ten at a time stays under the minute limit: 10 every 11 minutes.
    let allowed = 0;
    for (let i = 0; i < 61; i++) {
      const d = budget.consume("u", []);
      if (d.allowed) allowed++;
      else expect(d.reason).toBe("hour");
      now += 55_000;
    }
    expect(allowed).toBe(60);
    const refused = budget.consume("u", []);
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it("keeps a budget per user", () => {
    const budget = createWriteBudget({ now: () => 0 });
    for (let i = 0; i < 10; i++) budget.consume("a", []);
    expect(budget.consume("a", []).allowed).toBe(false);
    expect(budget.consume("b", []).allowed).toBe(true);
  });
});

describe("new external addresses", () => {
  const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `p${from + i}@ext.test`);

  it("refuses the call that would pass 200 distinct addresses in a UTC day, with the seconds to midnight", () => {
    let now = at("2026-12-01T22:00:00Z");
    const budget = createWriteBudget({ now: () => now });
    expect(budget.consume("u", many(150)).allowed).toBe(true);
    now += 120_000;
    expect(budget.consume("u", many(51, 150))).toEqual({ allowed: false, reason: "externals", retryAfterSeconds: 7080 });
  });

  it("counts an address once however many calls invite it, in any spelling", () => {
    let now = at("2026-12-01T10:00:00Z");
    const budget = createWriteBudget({ now: () => now });
    for (let i = 0; i < 30; i++) {
      expect(budget.consume("u", many(30).concat(["P0@EXT.test "])).allowed).toBe(true);
      now += 61_000;
    }
    expect(budget.consume("u", many(170, 30)).allowed).toBe(true);
    expect(budget.consume("u", ["one-more@ext.test"]).allowed).toBe(false);
  });

  it("starts again at UTC midnight", () => {
    let now = at("2026-12-01T23:59:00Z");
    const budget = createWriteBudget({ now: () => now });
    expect(budget.consume("u", many(200)).allowed).toBe(true);
    expect(budget.consume("u", ["x@ext.test"]).allowed).toBe(false);
    now = at("2026-12-02T00:00:01Z");
    expect(budget.consume("u", ["x@ext.test"]).allowed).toBe(true);
  });
});

describe("externalEmailsOf", () => {
  it("returns the lower-case addresses of the externals only", () => {
    expect(externalEmailsOf([{ kind: "user" }, { kind: "external", email: " A@B.test " }, { kind: "external" }])).toEqual(["a@b.test"]);
  });
});

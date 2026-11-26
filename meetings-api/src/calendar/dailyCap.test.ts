import { describe, expect, it } from "bun:test";
import { createDailyCap, secondsToUtcMidnight } from "./dailyCap";

// specs/20261126-meeting-scheduling T75 (plan amendment 6, F6/F7): counts and distinct sets per key per UTC day, in-process.

const at = (iso: string) => Date.parse(iso);

describe("consume", () => {
  it("counts units, refuses what would pass the limit and counts nothing for a refusal", () => {
    const cap = createDailyCap({ limit: 10, now: () => at("2026-12-01T10:00:00Z") });
    expect(cap.consume("u", 6)).toEqual({ allowed: true, used: 6 });
    const refused = cap.consume("u", 5);
    expect(refused.allowed).toBe(false);
    expect(cap.used("u")).toBe(6);
    expect(cap.consume("u", 4)).toEqual({ allowed: true, used: 10 });
    expect(cap.consume("u").allowed).toBe(false);
  });

  it("keeps a budget per key", () => {
    const cap = createDailyCap({ limit: 2, now: () => 0 });
    cap.consume("a", 2);
    expect(cap.consume("a").allowed).toBe(false);
    expect(cap.consume("b").allowed).toBe(true);
  });

  it("answers the seconds to UTC midnight and flags only the first refusal of the day", () => {
    let now = at("2026-12-01T23:59:00Z");
    const cap = createDailyCap({ limit: 1, now: () => now });
    cap.consume("u");
    const first = cap.consume("u");
    expect(first).toEqual({ allowed: false, used: 1, retryAfterSeconds: 60, first: true });
    now = at("2026-12-01T23:59:30Z");
    expect(cap.consume("u")).toEqual({ allowed: false, used: 1, retryAfterSeconds: 30, first: false });
  });

  it("resets at UTC midnight, and the refusal flag with it", () => {
    let now = at("2026-12-01T23:59:59Z");
    const cap = createDailyCap({ limit: 1, now: () => now });
    cap.consume("u");
    expect(cap.consume("u").allowed).toBe(false);
    now = at("2026-12-02T00:00:00Z");
    expect(cap.used("u")).toBe(0);
    expect(cap.consume("u")).toEqual({ allowed: true, used: 1 });
    const again = cap.consume("u");
    expect(again.allowed === false && again.first).toBe(true);
  });

  it("rejects a non-positive limit", () => {
    expect(() => createDailyCap({ limit: 0 })).toThrow();
  });
});

describe("consumeDistinct", () => {
  it("counts a distinct set without double-counting a repeated member", () => {
    const cap = createDailyCap({ limit: 3, now: () => 0 });
    expect(cap.consumeDistinct("u", ["a", "b", "a"])).toEqual({ allowed: true, used: 2 });
    expect(cap.consumeDistinct("u", ["b", "a"])).toEqual({ allowed: true, used: 2 });
    expect(cap.consumeDistinct("u", ["c", "a"])).toEqual({ allowed: true, used: 3 });
  });

  it("refuses new members past the limit and remembers none of them", () => {
    const cap = createDailyCap({ limit: 2, now: () => 0 });
    cap.consumeDistinct("u", ["a", "b"]);
    expect(cap.consumeDistinct("u", ["c"]).allowed).toBe(false);
    expect(cap.used("u")).toBe(2);
    // Members already seen still pass.
    expect(cap.consumeDistinct("u", ["a", "b"])).toEqual({ allowed: true, used: 2 });
  });

  it("forgets the set at UTC midnight", () => {
    let now = at("2026-12-01T12:00:00Z");
    const cap = createDailyCap({ limit: 1, now: () => now });
    cap.consumeDistinct("u", ["a"]);
    now = at("2026-12-02T00:00:01Z");
    expect(cap.consumeDistinct("u", ["b"])).toEqual({ allowed: true, used: 1 });
  });
});

describe("secondsToUtcMidnight", () => {
  it("rounds up and is at least 1", () => {
    expect(secondsToUtcMidnight(at("2026-12-01T00:00:00Z"))).toBe(86_400);
    expect(secondsToUtcMidnight(at("2026-12-01T23:59:59.500Z"))).toBe(1);
  });
});

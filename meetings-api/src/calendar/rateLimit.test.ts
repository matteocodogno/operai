import { describe, expect, test } from "bun:test";
import { createCalendarRateLimits, createRateWindow } from "./rateLimit";

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
};

describe("createRateWindow", () => {
  test("allows exactly `limit` calls then answers retryAfter", () => {
    const c = clock();
    const w = createRateWindow({ limit: 3, windowMs: 60_000, now: c.now });
    for (let i = 0; i < 3; i++) expect(w.consume("u1")).toEqual({ allowed: true });
    expect(w.consume("u1")).toEqual({ allowed: false, retryAfter: 60 });
  });

  test("retryAfter counts down to the oldest call leaving the window and rounds up to whole seconds", () => {
    const c = clock();
    const w = createRateWindow({ limit: 2, windowMs: 60_000, now: c.now });
    w.consume("u1");
    c.advance(10_000);
    w.consume("u1");
    c.advance(20_500);
    // oldest left at +60_000 from the first call: 29_500 ms to go -> 30 s
    expect(w.consume("u1")).toEqual({ allowed: false, retryAfter: 30 });
  });

  test("a refused call does not extend the wait and the slot frees when the oldest call expires", () => {
    const c = clock();
    const w = createRateWindow({ limit: 1, windowMs: 60_000, now: c.now });
    expect(w.consume("u1").allowed).toBe(true);
    c.advance(30_000);
    expect(w.consume("u1")).toEqual({ allowed: false, retryAfter: 30 });
    c.advance(29_999);
    expect(w.consume("u1")).toEqual({ allowed: false, retryAfter: 1 });
    c.advance(1);
    expect(w.consume("u1")).toEqual({ allowed: true });
  });

  test("keys are independent", () => {
    const c = clock();
    const w = createRateWindow({ limit: 1, windowMs: 60_000, now: c.now });
    expect(w.consume("a").allowed).toBe(true);
    expect(w.consume("b").allowed).toBe(true);
    expect(w.consume("a").allowed).toBe(false);
  });

  test("expired keys are swept when the map grows", () => {
    const c = clock();
    const w = createRateWindow({ limit: 1, windowMs: 1_000, now: c.now, sweepAt: 3 });
    for (const k of ["a", "b", "c"]) w.consume(k);
    expect(w.size()).toBe(3);
    c.advance(1_001);
    w.consume("d");
    expect(w.size()).toBe(1);
  });

  test("rejects a nonsensical window", () => {
    expect(() => createRateWindow({ limit: 0, windowMs: 1 })).toThrow();
    expect(() => createRateWindow({ limit: 1, windowMs: 0 })).toThrow();
  });
});

describe("createCalendarRateLimits", () => {
  test("availability allows 20 per minute per caller, the 21st waits", () => {
    const c = clock();
    const limits = createCalendarRateLimits(c.now);
    for (let i = 0; i < 20; i++) expect(limits.consume("availability", "u1").allowed).toBe(true);
    expect(limits.consume("availability", "u1")).toEqual({ allowed: false, retryAfter: 60 });
    expect(limits.consume("availability", "u2").allowed).toBe(true);
  });

  test("events allows 30 per minute per caller, the 31st waits", () => {
    const c = clock();
    const limits = createCalendarRateLimits(c.now);
    for (let i = 0; i < 30; i++) expect(limits.consume("events", "u1").allowed).toBe(true);
    expect(limits.consume("events", "u1")).toEqual({ allowed: false, retryAfter: 60 });
  });

  test("the two windows do not share a budget", () => {
    const c = clock();
    const limits = createCalendarRateLimits(c.now);
    for (let i = 0; i < 20; i++) limits.consume("availability", "u1");
    expect(limits.consume("availability", "u1").allowed).toBe(false);
    expect(limits.consume("events", "u1").allowed).toBe(true);
  });
});

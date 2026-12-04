import { describe, expect, it } from "bun:test";
import { isForeignKeyRefusal } from "./dbErrors";

describe("isForeignKeyRefusal", () => {
  it("recognises Prisma's P2003 (SQLSTATE 23503, Postgres up to 17)", () => {
    expect(isForeignKeyRefusal({ code: "P2003" })).toBe(true);
  });

  it("recognises the adapter's unmapped RESTRICT refusal (SQLSTATE 23001, newer Postgres) and a mapped one", () => {
    expect(isForeignKeyRefusal({ name: "DriverAdapterError", cause: { kind: "postgres", originalCode: "23001" } })).toBe(true);
    expect(isForeignKeyRefusal({ cause: { kind: "postgres", originalCode: "23503" } })).toBe(true);
    expect(isForeignKeyRefusal({ cause: { kind: "ForeignKeyConstraintViolation", originalCode: "23503" } })).toBe(true);
  });

  it("is false for anything else", () => {
    expect(isForeignKeyRefusal({ code: "P2002" })).toBe(false);
    expect(isForeignKeyRefusal({ cause: { kind: "postgres", originalCode: "23505" } })).toBe(false);
    expect(isForeignKeyRefusal(new Error("boom"))).toBe(false);
    expect(isForeignKeyRefusal(null)).toBe(false);
    expect(isForeignKeyRefusal("P2003")).toBe(false);
  });
});

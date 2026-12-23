import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { db, describeQueryError } from "./db";

// A failed query is still a signal for the operator, by its code, and never carries the database's own text (T17).
const ROW = "Failing row contains (sentinel.guest.9f3a7c@client.test, Sentinel Nameplate 4d1e)";

describe("describeQueryError", () => {
  it("names the SQLSTATE and the target", () => {
    const line = describeQueryError({
      message: `\nInvalid \`prisma.$executeRawUnsafe()\` invocation:\n\nRaw query failed. Code: \`23514\`. Message: \`${ROW}\``,
      target: "$executeRawUnsafe",
    });
    expect(line).toBe("prisma:error code=23514 target=$executeRawUnsafe");
  });

  it("names a Prisma code when the message carries one", () => {
    expect(describeQueryError({ message: `Unique constraint failed (${ROW}) P2002`, target: "project.create" })).toBe(
      "prisma:error code=P2002 target=project.create",
    );
  });

  it("falls back to unknown and never echoes an unexpected message or target", () => {
    const line = describeQueryError({ message: ROW, target: ROW });
    expect(line).toBe("prisma:error code=unknown target=unknown");
    expect(describeQueryError({})).toBe("prisma:error code=unknown target=unknown");
  });
});

describe("db error log", () => {
  const lines: string[] = [];
  const spies: ReturnType<typeof spyOn>[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      spies.push(spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))));
    }
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  it("logs a failed query with its database code and none of the database's text", async () => {
    await expect(
      (async () => db.$executeRawUnsafe(`DO $$ BEGIN RAISE EXCEPTION '${ROW}' USING ERRCODE = '23514'; END $$`))(),
    ).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50)); // Prisma emits its log event after the rejection settles
    const logged = lines.filter((line) => line.startsWith("prisma:error"));
    expect(logged).toEqual(["prisma:error code=23514 target=$executeRawUnsafe"]);
    const all = lines.join("\n");
    expect(all).not.toContain("sentinel.guest");
    expect(all).not.toContain("Nameplate");
    expect(all).not.toContain("Failing row");
  });
});

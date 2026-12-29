/**
 * No guest data in an error log (specs/20261221-service-desk-portal T7, plan R-N10): a database error can quote the row it
 * refused, and `index.ts` logs an uncaught error whole. Made-up data only.
 */
import { describe, expect, it } from "bun:test";
import { inspect } from "node:util";
import { ProblemError, conflict } from "./problem";
import { withoutGuestData } from "./withoutGuestData";

const ADDRESS = "sentinel.guest@example.test";

const failWith = (error: unknown) => () => Promise.reject(error);
const caught = async (work: () => Promise<unknown>): Promise<Error> => {
  try {
    await withoutGuestData(work);
  } catch (error) {
    return error as Error;
  }
  throw new Error("nothing was thrown");
};

describe("withoutGuestData", () => {
  it("answers what the work answers", async () => {
    expect(await withoutGuestData(async () => 7)).toBe(7);
  });

  it("replaces a failure by one that says only that a guest read or write failed, with the database's code", async () => {
    const database = Object.assign(new Error(`Failing row contains (${ADDRESS})`, { cause: new Error(ADDRESS) }), {
      code: "23514",
      meta: { detail: ADDRESS },
    });
    const error = await caught(failWith(database));
    expect(error.message).toBe("A guest read or write failed (23514)");
    expect(inspect(error, { depth: 10 })).not.toContain(ADDRESS);
  });

  it("says it without a code when there is none, whatever was thrown", async () => {
    for (const thrown of [new Error(ADDRESS), ADDRESS, null, { code: 42, message: ADDRESS }]) {
      expect((await caught(failWith(thrown))).message).toBe("A guest read or write failed");
    }
  });

  it("lets a refusal through, and a NUL refusal (the global handler answers it from codes alone)", async () => {
    const refusal = conflict("desk_inactive", "no");
    expect(await caught(failWith(refusal))).toBe(refusal);
    expect(refusal).toBeInstanceOf(ProblemError);
    const nul = Object.assign(new Error("invalid byte sequence"), { code: "22021" });
    expect(await caught(failWith(nul))).toBe(nul);
  });
});

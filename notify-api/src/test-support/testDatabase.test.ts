import { describe, expect, it } from "bun:test";
import { assertTestDatabase } from "./testDatabase";

describe("assertTestDatabase", () => {
  it("accepts a database whose name ends in _test", () => {
    const url = "postgresql://u:p@localhost:5435/notify_test";
    expect(assertTestDatabase(url)).toBe(url);
  });

  it("refuses any other database, or none, without echoing the URL", () => {
    for (const url of ["postgresql://u:sentinel-pw@localhost:5435/notify", "postgresql://u:sentinel-pw@localhost/", ""]) {
      let message = "";
      try {
        assertTestDatabase(url);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("_test");
      expect(message).not.toContain("sentinel-pw");
    }
  });
});

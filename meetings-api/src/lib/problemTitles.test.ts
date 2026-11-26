import { describe, expect, it } from "bun:test";
import { problemBody, titleFor } from "./problem";

describe("problem titles", () => {
  it("names 412, 501 and 504", () => {
    expect(titleFor(412)).toBe("Precondition Failed");
    expect(titleFor(501)).toBe("Not Implemented");
    expect(titleFor(504)).toBe("Gateway Timeout");
    expect(titleFor(503)).toBe("Service Unavailable");
  });

  it("answers Error for an unlisted status", () => {
    expect(titleFor(418)).toBe("Error");
  });

  it("a 412 stale problem carries the fixed title", () => {
    const body = problemBody({ status: 412, detail: "stale", code: "stale" }, "/x");
    expect(body["title"]).toBe("Precondition Failed");
  });
});

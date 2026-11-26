import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { onError } from "./index";

// A test-local app: the shared `app` has its matcher built by earlier test files.
const app = new Hono();
app.onError(onError);

const secret = "ada.lovelace@example.com";

for (const status of [418, 503]) {
  app.get(`/__onerror-test-${status}`, () => {
    throw Object.assign(new Error(`boom for ${secret}`), { status });
  });
}
const failing = (status: number) => `/__onerror-test-${status}`;

describe("app.onError title", () => {
  it("an unlisted status answers the generic title and never the message", async () => {
    const res = await app.request(failing(418));
    expect(res.status).toBe(418);
    const text = await res.text();
    expect((JSON.parse(text) as { title: string }).title).toBe("Error");
    expect(text).not.toContain(secret);
  });

  it("does not leak the message under NODE_ENV=production", async () => {
    const before = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production";
    try {
      const text = await (await app.request(failing(418))).text();
      expect(text).not.toContain(secret);
      expect(text).not.toContain("boom");
    } finally {
      if (before === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = before;
    }
  });

  it("a 503 answers Service Unavailable", async () => {
    const res = await app.request(failing(503));
    expect(((await res.json()) as { title: string }).title).toBe("Service Unavailable");
  });
});

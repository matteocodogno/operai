import { describe, expect, test } from "bun:test";
import { resolveParticipantEmails } from "./directory";

const BEARER = "Bearer caller.jwt.value";

function stub(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond(String(input), init ?? {});
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const roster = (users: unknown[]) => Response.json({ users });

describe("resolveParticipantEmails", () => {
  test("forwards the caller's Bearer verbatim to the directory and maps ids to lower-cased emails", async () => {
    const s = stub(() =>
      roster([
        { id: "u1", name: "Anna", email: "Anna.Rossi@WellD.ch", entity: "ch" },
        { id: "u2", name: "Beat", email: "beat@welld.it", entity: "it" },
        { id: "u3", name: "Not asked", email: "x@welld.ch", entity: "ch" },
      ]),
    );
    const out = await resolveParticipantEmails(BEARER, ["u1", "u2", "u1"], { baseUrl: "http://auth.test/", fetchImpl: s.fetchImpl });
    expect(out).toEqual({
      status: "ok",
      emails: new Map([
        ["u1", "anna.rossi@welld.ch"],
        ["u2", "beat@welld.it"],
      ]),
    });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.url).toBe("http://auth.test/authz/users/directory");
    const headers = s.calls[0]?.init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(BEARER);
    expect(s.calls[0]?.init.method).toBe("GET");
    expect(s.calls[0]?.init.redirect).toBe("error");
  });

  test("an id outside the active roster is inactive (all such ids named, the others not)", async () => {
    const s = stub(() => roster([{ id: "u1", name: "A", email: "a@welld.ch", entity: "ch" }]));
    const out = await resolveParticipantEmails(BEARER, ["u1", "gone", "ghost"], { baseUrl: "http://auth.test", fetchImpl: s.fetchImpl });
    expect(out).toEqual({ status: "inactive", ids: ["gone", "ghost"] });
  });

  test("no ids: ok with no call", async () => {
    const s = stub(() => roster([]));
    expect(await resolveParticipantEmails(BEARER, [], { baseUrl: "http://auth.test", fetchImpl: s.fetchImpl })).toEqual({ status: "ok", emails: new Map() });
    expect(s.calls).toHaveLength(0);
  });

  test.each([
    ["500", () => new Response("boom", { status: 500 })],
    ["503", () => new Response("down", { status: 503 })],
    ["429", () => new Response("slow", { status: 429 })],
    ["401", () => new Response("no", { status: 401 })],
    ["403", () => new Response("no", { status: 403 })],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a body without users", () => Response.json({ people: [] })],
    ["an entry without an email", () => roster([{ id: "u1", name: "A" }])],
    ["an entry with an unusable email", () => roster([{ id: "u1", email: "not-an-email" }])],
  ])("auth answering %s is identity_unavailable (fail closed)", async (_label, respond) => {
    const s = stub(respond);
    expect(await resolveParticipantEmails(BEARER, ["u1"], { baseUrl: "http://auth.test", fetchImpl: s.fetchImpl })).toEqual({
      status: "identity_unavailable",
    });
  });

  test("a transport failure and a timeout are identity_unavailable", async () => {
    const down = stub(() => {
      throw new TypeError("connect ECONNREFUSED");
    });
    expect(await resolveParticipantEmails(BEARER, ["u1"], { baseUrl: "http://auth.test", fetchImpl: down.fetchImpl })).toEqual({
      status: "identity_unavailable",
    });
    const slow = stub((_url, init) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))));
    expect(await resolveParticipantEmails(BEARER, ["u1"], { baseUrl: "http://auth.test", fetchImpl: slow.fetchImpl, timeoutMs: 20 })).toEqual({
      status: "identity_unavailable",
    });
  });

  test("a header that is not a Bearer is never forwarded", async () => {
    const s = stub(() => roster([]));
    for (const header of ["", "Basic abc", "Bearer ", "bearer x"]) {
      expect(await resolveParticipantEmails(header, ["u1"], { baseUrl: "http://auth.test", fetchImpl: s.fetchImpl })).toEqual({
        status: "identity_unavailable",
      });
    }
    expect(s.calls).toHaveLength(0);
  });

  test("a missing auth base URL is identity_unavailable, not an allow", async () => {
    const s = stub(() => roster([]));
    expect(await resolveParticipantEmails(BEARER, ["u1"], { baseUrl: "", fetchImpl: s.fetchImpl })).toEqual({ status: "identity_unavailable" });
    expect(s.calls).toHaveLength(0);
  });

  test("the warning names a closed reason and nothing from the request or the answer", async () => {
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      const s = stub(() => roster([{ id: "secret-id-1", email: "leak@welld.ch.broken" , name: "Secret Name" }, { nope: true }]));
      await resolveParticipantEmails("Bearer very.secret.token", ["secret-id-1"], { baseUrl: "http://auth.test", fetchImpl: s.fetchImpl });
    } finally {
      console.warn = original;
    }
    const logged = lines.join("\n");
    expect(logged).toContain("[calendar] directory unavailable reason=");
    for (const secret of ["secret-id-1", "Secret Name", "leak@", "very.secret.token"]) expect(logged).not.toContain(secret);
  });
});

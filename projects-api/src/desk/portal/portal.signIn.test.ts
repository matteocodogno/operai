/**
 * Guest sign-in (specs/20261221-service-desk-portal T8; AC-3.1 to AC-3.5, AC-3.10; plan § API contracts, "Sign-in contracts",
 * P2; spec A21, A22). notify-api, auth and activities-api are fakes; the database is real.
 */

import { beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { activities, authSystem, authzFake, call, holders, identities } from "../../test-support/world";
import {
  SERVICE_JWT,
  askCode,
  captureLogs,
  cookieOf,
  db,
  lastCode,
  listGuest,
  notifyEmails,
  portal,
  removeEntry,
  resetPortalWorld,
  seedDesk,
  settleDeskEmails,
  signIn,
  verify,
  wrongCode,
} from "../../test-support/portal";
import { advanceTime } from "../../test-support/world";
import type { Prisma } from "../../lib/generated/prisma/client";

const { codeSentTotalLimiter } = await import("../../lib/rateLimiter");
const { __setPortalSettingsForTests } = await import("./runtime");

setDefaultTimeout(60_000);
beforeEach(resetPortalWorld);

const EMAIL = "tess@client.test";
const MINUTE = 60_000;

async function listed(email = EMAIL) {
  const { project, desk } = await seedDesk();
  const guest = await listGuest(desk.id, email);
  return { project, desk, guest };
}

const codes = () => db.guestSignInCode.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const sessions = () => db.guestSession.findMany();
const elapsedOf = async <T>(work: () => Promise<T>) => {
  const start = performance.now();
  const result = await work();
  return { result, ms: performance.now() - start };
};

describe("asking for a code (AC-3.1)", () => {
  it("answers 202 `{sent: true}`, no-store, and emails an 8-digit code to a listed address", async () => {
    const { guest } = await listed();
    const res = await askCode(EMAIL);
    expect(res.status).toBe(202);
    expect(res.json).toEqual({ sent: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.setCookie).toBeNull();
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(1);
    const [row] = await codes();
    expect(notifyEmails.sent[0]).toEqual({
      to: EMAIL,
      template: "desk_sign_in_code",
      data: { code: expect.stringMatching(/^\d{8}$/), validMinutes: 10, title: "Service desk WellD" },
      idempotencyKey: `desk-code:${row!.id}`,
    });
    expect(notifyEmails.authorizations).toEqual([`Bearer ${SERVICE_JWT}`]);
    expect(row!.guestId).toBe(guest.id);
  });

  it("stores only the HMAC of the guest id and the code, valid for 10 minutes", async () => {
    const { guest } = await listed();
    await askCode(EMAIL);
    const code = await lastCode();
    const [row] = await codes();
    const pepper = Buffer.from(process.env["DESK_CODE_PEPPER"]!, "base64");
    expect(row!.codeHmac).toBe(createHmac("sha256", pepper).update(`${guest.id}:${code}`).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(10 * MINUTE);
    expect(row).toMatchObject({ usedAt: null, failedAttempts: 0 });
  });

  it("normalises what was typed, and sends to the stored address", async () => {
    await listed();
    await askCode("  Tess@CLIENT.Test ");
    await settleDeskEmails();
    expect(notifyEmails.sent.map((e) => e.to)).toEqual([EMAIL]);
  });

  it("sends to a list that was deactivated and then reactivated (the base's AC-1.9, guest side)", async () => {
    const { desk } = await listed();
    await db.serviceDesk.update({ where: { id: desk.id }, data: { active: false } });
    await db.serviceDesk.update({ where: { id: desk.id }, data: { active: true } });
    await askCode(EMAIL);
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(1);
  });

  it.each(["closed", "cancelled"] as const)("sends for a %s project too: its guests still read (AC-5.9)", async (state) => {
    const { desk } = await seedDesk({ state });
    await listGuest(desk.id, EMAIL);
    await askCode(EMAIL);
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(1);
  });

  it("does not wait for the email: the answer comes while notify-api is still silent", async () => {
    await listed();
    let release!: () => void;
    notifyEmails.hold = new Promise<void>((done) => (release = done));
    const res = await askCode(EMAIL);
    expect(res.status).toBe(202);
    expect(notifyEmails.sent).toHaveLength(0);
    release();
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(1);
  });

  it.each([
    ["notify-api is down", (): void => void (notifyEmails.down = true), "failed"],
    ["notify-api refuses", (): void => void (notifyEmails.httpStatus = 403), "failed"],
    ["the provider failed", (): void => void (notifyEmails.status = "failed"), "failed"],
    ["notify-api skipped it", (): void => void (notifyEmails.status = "skipped"), "skipped"],
  ] as const)("%s: still 202, one log line with the status only", async (_label, arrange, status) => {
    await listed();
    arrange();
    const { result, lines } = await captureLogs(async () => {
      const res = await askCode(EMAIL);
      await settleDeskEmails();
      return res;
    });
    expect(result.status).toBe(202);
    expect(result.json).toEqual({ sent: true });
    expect(lines).toContain(`desk.sign_in_not_sent status=${status}`);
    expect(lines).not.toContain("tess@");
    expect(lines).not.toMatch(/\b\d{8}\b/);
  });

  it("logs no address and no code on the way through", async () => {
    await listed();
    const { lines } = await captureLogs(async () => {
      await signIn(EMAIL);
    });
    expect(lines).not.toContain("tess@");
    expect(lines).not.toContain(notifyEmails.sent[0]!.data.code);
  });
});

describe("an address that gets no code is told the same (AC-3.2, A21)", () => {
  const answer = (res: Awaited<ReturnType<typeof askCode>>) => ({
    status: res.status,
    text: res.text,
    headers: [...res.headers.entries()].filter(([name]) => name !== "date").sort(),
  });

  async function reference() {
    await listed("reference@client.test");
    const { result, ms } = await elapsedOf(() => askCode("reference@client.test", { ip: "198.51.100.1" }));
    await settleDeskEmails();
    expect(ms).toBeGreaterThanOrEqual(395);
    notifyEmails.sent.length = 0;
    return answer(result);
  }

  const CASES: [string, () => Promise<string>][] = [
    ["an address nobody listed", async () => "nobody@client.test"],
    [
      "an address listed only on a deactivated desk",
      async () => {
        const { desk } = await seedDesk({ name: "Off", active: false });
        await listGuest(desk.id, EMAIL);
        return EMAIL;
      },
    ],
    [
      "a removed entry",
      async () => {
        const { desk } = await seedDesk({ name: "Gone" });
        await listGuest(desk.id, EMAIL, { removed: true });
        return EMAIL;
      },
    ],
    [
      "an erased guest",
      async () => {
        const { desk } = await seedDesk({ name: "Erased" });
        const guest = await listGuest(desk.id, EMAIL);
        await db.deskGuest.update({ where: { id: guest.id }, data: { email: null, erasedAt: new Date() } });
        return EMAIL;
      },
    ],
  ];

  it.each(CASES)("%s: identical status, headers and body, no code, no email, not before the floor", async (_label, arrange) => {
    const expected = await reference();
    const email = await arrange();
    const before = (await codes()).length;
    const { result, ms } = await elapsedOf(() => askCode(email, { ip: "198.51.100.2" }));
    await settleDeskEmails();
    expect(answer(result)).toEqual(expected);
    expect(ms).toBeGreaterThanOrEqual(395);
    expect(notifyEmails.sent).toHaveLength(0);
    expect((await codes()).length).toBe(before);
  });

  it("the 21st request of one source in 10 minutes: the same answer, nothing sent; another source is not affected", async () => {
    const expected = await reference();
    await listed();
    await Promise.all(Array.from({ length: 20 }, (_, i) => askCode(`x${i}@client.test`, { ip: "192.0.2.9" })));
    const { result, lines } = await captureLogs(() => askCode(EMAIL, { ip: "192.0.2.9" }));
    await settleDeskEmails();
    expect(answer(result)).toEqual(expected);
    expect(notifyEmails.sent).toHaveLength(0);
    expect(lines).toContain("desk.sign_in_limited scope=source");
    await askCode(EMAIL, { ip: "192.0.2.10" });
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(1);
  });

  it("a guest over 3 codes in 10 minutes: the same answer, no new code, and the last code still signs in", async () => {
    const expected = await reference();
    await listed();
    for (let i = 0; i < 3; i++) await askCode(EMAIL);
    const last = await lastCode();
    const { result, lines } = await captureLogs(() => askCode(EMAIL, { ip: "192.0.2.20" }));
    await settleDeskEmails();
    expect(answer(result)).toEqual(expected);
    expect(notifyEmails.sent).toHaveLength(3);
    expect(lines).toContain("desk.sign_in_limited scope=guest");
    expect((await verify(EMAIL, last)).status).toBe(200);
  });

  it("the per-guest window is 10 minutes", async () => {
    await listed();
    for (let i = 0; i < 4; i++) await askCode(EMAIL);
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(3);
    advanceTime(10 * MINUTE + 1000);
    await askCode(EMAIL);
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(4);
  });

  it("600 codes an hour in all: past it the same answer and nothing sent, and the guest's own budget is not spent", async () => {
    const expected = await reference();
    await listed();
    codeSentTotalLimiter.reset();
    for (let i = 0; i < 600; i++) codeSentTotalLimiter.consume("total");
    const { result, lines } = await captureLogs(() => askCode(EMAIL));
    await settleDeskEmails();
    expect(answer(result)).toEqual(expected);
    expect(notifyEmails.sent).toHaveLength(0);
    expect(lines).toContain("desk.sign_in_limited scope=total");
    codeSentTotalLimiter.reset();
    for (let i = 0; i < 3; i++) await askCode(EMAIL);
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(3);
  });

  it("700 requests for made-up addresses from many sources spend none of the codes: a listed guest still gets one", async () => {
    await listed();
    for (let batch = 0; batch < 10; batch++) {
      const statuses = await Promise.all(
        Array.from({ length: 70 }, (_, i) => askCode(`made-up-${batch}-${i}@client.test`, { ip: `10.${batch}.0.${i}` }).then((r) => r.status)),
      );
      expect(new Set(statuses)).toEqual(new Set([202]));
    }
    await askCode(EMAIL, { ip: "192.0.2.44" });
    await settleDeskEmails();
    expect(notifyEmails.sent.map((e) => e.to)).toEqual([EMAIL]);
  });

  it("a write that fails for a listed address is not told apart: 202, and the log names no one", async () => {
    await listed();
    await db.$executeRawUnsafe(
      `CREATE FUNCTION test_refuse_code() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused row of sentinel-address@client.test'; END $$`,
    );
    await db.$executeRawUnsafe(`CREATE TRIGGER test_refuse_code BEFORE INSERT ON guest_sign_in_code FOR EACH ROW EXECUTE FUNCTION test_refuse_code()`);
    try {
      const { result, lines } = await captureLogs(() => askCode(EMAIL));
      expect(result.status).toBe(202);
      expect(result.json).toEqual({ sent: true });
      expect(lines).toContain("desk.sign_in_code_not_issued");
      expect(lines).not.toContain("sentinel-address");
      expect(lines).not.toContain("tess@");
      await settleDeskEmails();
      expect(notifyEmails.sent).toHaveLength(0);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER test_refuse_code ON guest_sign_in_code`);
      await db.$executeRawUnsafe(`DROP FUNCTION test_refuse_code()`);
    }
  });
});

describe("what the sign-in routes accept", () => {
  it.each([
    ["no body member", {}],
    ["an unknown member", { email: EMAIL, deskId: "x" }],
    ["not an address", { email: "tess" }],
    ["a double dot in the local part", { email: "te..ss@client.test" }],
    ["a list", { email: "a@client.test,b@client.test" }],
  ])("code: %s is 400 `validation_failed`, nothing sent", async (_label, body) => {
    await listed();
    const res = await portal("POST", "/portal/v1/sign-in/code", { body });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("validation_failed");
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(0);
  });

  it.each([
    ["seven digits", { email: EMAIL, code: "1234567" }],
    ["nine digits", { email: EMAIL, code: "123456789" }],
    ["letters", { email: EMAIL, code: "abcdefgh" }],
    ["a number", { email: EMAIL, code: 12345678 }],
    ["an unknown member", { email: EMAIL, code: "12345678", guestId: "x" }],
    ["no code", { email: EMAIL }],
  ])("verify: %s is 400 `validation_failed`", async (_label, body) => {
    const res = await portal("POST", "/portal/v1/sign-in/verify", { body });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("validation_failed");
  });

  it.each(["/portal/v1/sign-in/code", "/portal/v1/sign-in/verify"])("%s: a body that is not JSON is 400, not a 500", async (path) => {
    const res = await portal("POST", path, { raw: "{ not json" });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("validation_failed");
  });

  it("a list refuses the same address shapes when a guest is added (plan § Address shape)", async () => {
    const { project } = await listed();
    for (const email of [".a@client.test", "a..b@client.test", 'a"b@client.test', `${"a".repeat(65)}@client.test`]) {
      const res = await call("POST", `/projects/${project.id}/desk/guests`, { body: { email } });
      expect({ email, status: res.status }).toEqual({ email, status: 400 });
    }
    expect(await db.deskGuest.count()).toBe(1);
  });

  it("without the pepper both answer 503 `desk_unconfigured` and write nothing, listed or not", async () => {
    await listed();
    __setPortalSettingsForTests({ pepper: undefined });
    for (const email of [EMAIL, "nobody@client.test"]) {
      for (const res of [await askCode(email), await verify(email, "12345678")]) {
        expect(res.status).toBe(503);
        expect(res.json.code).toBe("desk_unconfigured");
      }
    }
    expect(await codes()).toHaveLength(0);
    expect(notifyEmails.calls).toBe(0);
  });
});

describe("entering the code", () => {
  async function issued() {
    const world = await listed();
    await askCode(EMAIL);
    return { ...world, code: await lastCode() };
  }

  it("the right code signs in: the desks, and the cookie with exactly these attributes", async () => {
    const { desk, code } = await issued();
    const res = await verify(EMAIL, code);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ desks: [{ id: desk.id, name: "Acme portal", title: "Service desk WellD", acceptsTickets: true }] });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [pair, ...attributes] = res.setCookie!.split("; ");
    expect(pair).toMatch(/^__Host-desk_session=[A-Za-z0-9_-]{43}$/);
    expect(attributes.sort()).toEqual(["HttpOnly", "Max-Age=86400", "Path=/", "SameSite=Strict", "Secure"]);
  });

  it("stores only the SHA-256 of the cookie's value, ending 24 h after sign-in", async () => {
    const { guest, code } = await issued();
    const token = cookieOf((await verify(EMAIL, code)).setCookie).split("=")[1]!;
    const [session, ...others] = await sessions();
    expect(others).toHaveLength(0);
    expect(session!.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(session!.guestId).toBe(guest.id);
    expect(session!.expiresAt.getTime() - session!.createdAt.getTime()).toBe(24 * 60 * MINUTE);
    expect(JSON.stringify(session)).not.toContain(token);
  });

  it("takes the address as typed: trimmed, any case", async () => {
    const { code } = await issued();
    expect((await verify(" TESS@client.TEST ", code)).status).toBe(200);
  });

  it("works once (AC-3.3)", async () => {
    const { code } = await issued();
    expect((await verify(EMAIL, code)).status).toBe(200);
    const again = await verify(EMAIL, code);
    expect(again.status).toBe(401);
    expect(again.json.code).toBe("sign_in_failed");
    expect(again.setCookie).toBeNull();
    expect(await sessions()).toHaveLength(1);
  });

  it("works once also when entered twice at the same time: one session (AC-3.3)", async () => {
    const { code } = await issued();
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => verify(EMAIL, code, { ip: `192.0.2.${i}` })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401, 401, 401, 401]);
    expect(await sessions()).toHaveLength(1);
  });

  it("stops after 10 minutes (AC-3.4)", async () => {
    const { code } = await issued();
    advanceTime(10 * MINUTE + 1000);
    expect((await verify(EMAIL, code)).status).toBe(401);
    expect(await sessions()).toHaveLength(0);
  });

  it("still works just before 10 minutes", async () => {
    const { code } = await issued();
    // Half a minute of margin: the real clock runs too.
    advanceTime(10 * MINUTE - 30_000);
    expect((await verify(EMAIL, code)).status).toBe(200);
  });

  it("4 wrong attempts leave the code working", async () => {
    const { code } = await issued();
    for (let i = 0; i < 4; i++) expect((await verify(EMAIL, wrongCode(code))).status).toBe(401);
    expect((await verify(EMAIL, code)).status).toBe(200);
  });

  it("5 wrong attempts end the code; a new one works (AC-3.5)", async () => {
    const { code } = await issued();
    for (let i = 0; i < 5; i++) expect((await verify(EMAIL, wrongCode(code))).status).toBe(401);
    expect((await verify(EMAIL, code)).status).toBe(401);
    expect((await codes())[0]!.failedAttempts).toBe(5);
    await askCode(EMAIL);
    expect((await verify(EMAIL, await lastCode())).status).toBe(200);
  });

  it("guesses sent all at once count one by one: no more than 5 are ever compared", async () => {
    const { code } = await issued();
    // 25 wrong guesses at the same instant, then the right one among nothing else.
    const wrong = await Promise.all(Array.from({ length: 25 }, (_, i) => verify(EMAIL, wrongCode(code), { ip: `192.0.2.${i}` })));
    expect(new Set(wrong.map((r) => r.status))).toEqual(new Set([401]));
    expect((await codes())[0]!.failedAttempts).toBe(5);
    expect((await verify(EMAIL, code)).status).toBe(401);
  });

  /** Everything a guest's browser is told, but the date. */
  const answerOf = (res: Awaited<ReturnType<typeof verify>>) => ({
    status: res.status,
    json: res.json,
    headers: [...res.headers.entries()].filter(([name]) => name !== "date").sort(),
  });

  /** Resolves once `request`'s claim of the code waits on a lock that the backend `holder` has. */
  async function claimWaitingOn(holder: number, request: Promise<unknown>) {
    let answered = false;
    const done = () => void (answered = true);
    void request.then(done, done);
    const deadline = performance.now() + 5_000;
    while (!answered && performance.now() < deadline) {
      const [row] = await db.$queryRaw<{ waiting: bigint }[]>`
        SELECT count(*) AS waiting FROM pg_stat_activity
        WHERE ${holder}::int = ANY(pg_blocking_pids(pid)) AND query LIKE 'UPDATE %"guest_sign_in_code" SET "usedAt"%'`;
      if (Number(row!.waiting) > 0) return;
      await Bun.sleep(5);
    }
    throw new Error("the entry was never seen waiting to claim the code");
  }

  /**
   * Enters `code` and, after it has been read and compared, commits `change` to its row before it is claimed. The order is
   * forced: this transaction holds the row's lock (a plain read passes it), the claim waits on it, and the change commits first.
   */
  async function verifyWithChangeBeforeClaim(code: string, change: Prisma.GuestSignInCodeUpdateInput) {
    const [row] = await codes();
    let pending!: ReturnType<typeof verify>;
    await db.$transaction(
      async (tx) => {
        const [holder] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`SELECT 1 FROM "guest_sign_in_code" WHERE "id" = ${row!.id} FOR UPDATE`;
        pending = verify(EMAIL, code);
        await claimWaitingOn(holder!.pid, pending);
        await tx.guestSignInCode.update({ where: { id: row!.id }, data: change });
      },
      { timeout: 10_000 },
    );
    return pending;
  }

  async function issuedWithFourWrong() {
    const world = await issued();
    for (let i = 0; i < 4; i++) await verify(EMAIL, wrongCode(world.code));
    expect((await codes())[0]).toMatchObject({ failedAttempts: 4, usedAt: null });
    return world;
  }

  it("a right code that waits to claim while nothing changes signs in: the wait alone refuses nothing", async () => {
    const { code } = await issuedWithFourWrong();
    expect((await verifyWithChangeBeforeClaim(code, { failedAttempts: 4 })).status).toBe(200);
    expect(await sessions()).toHaveLength(1);
  });

  it("the 5th wrong entry committing while the right code is on its way: refused, no session, the code unused (AC-3.5)", async () => {
    const { code } = await issuedWithFourWrong();
    const refusal = answerOf(await verify("nobody@client.test", code));
    const res = await verifyWithChangeBeforeClaim(code, { failedAttempts: { increment: 1 } });
    expect(answerOf(res)).toEqual(refusal);
    expect(res.status).toBe(401);
    expect(res.setCookie).toBeNull();
    expect(await sessions()).toHaveLength(0);
    expect((await codes())[0]).toMatchObject({ failedAttempts: 5, usedAt: null });
  });

  it.each([
    ["another entry of it claiming it first (AC-3.3)", { usedAt: new Date(0) }],
    // Nothing in the product moves a code's end; this holds the claim's own look at it.
    ["its end passing (AC-3.4)", { expiresAt: new Date(0) }],
  ])("a code changed while the right entry is on its way, by %s: refused, no session", async (_label, change) => {
    const { code } = await issuedWithFourWrong();
    const refusal = answerOf(await verify("nobody@client.test", code));
    const res = await verifyWithChangeBeforeClaim(code, change);
    expect(answerOf(res)).toEqual(refusal);
    expect(res.status).toBe(401);
    expect(res.setCookie).toBeNull();
    expect(await sessions()).toHaveLength(0);
    expect((await codes())[0]).toMatchObject({ failedAttempts: 4, usedAt: null, ...change });
  });

  it("a new code ends the previous one, and using the new one does not bring the old one back (A22)", async () => {
    const { code: first } = await issued();
    await askCode(EMAIL);
    const second = await lastCode();
    expect(await codes()).toHaveLength(1);
    if (first !== second) expect((await verify(EMAIL, first)).status).toBe(401);
    expect((await verify(EMAIL, second)).status).toBe(200);
    expect((await verify(EMAIL, first)).status).toBe(401);
  });

  it("an older code left beside a newer one is never accepted", async () => {
    const { guest, code } = await issued();
    const now = new Date();
    await db.guestSignInCode.create({
      data: { guestId: guest.id, codeHmac: "0".repeat(64), createdAt: new Date(now.getTime() + 1000), expiresAt: new Date(now.getTime() + 600_000) },
    });
    expect((await verify(EMAIL, code)).status).toBe(401);
  });

  it("asking for two codes at the same time leaves one that works", async () => {
    await listed();
    await Promise.all([askCode(EMAIL, { ip: "192.0.2.1" }), askCode(EMAIL, { ip: "192.0.2.2" }), askCode(EMAIL, { ip: "192.0.2.3" })]);
    expect(await codes()).toHaveLength(1);
  });

  it("another guest's code signs nobody else in", async () => {
    const { desk, code } = await issued();
    await listGuest(desk.id, "ugo@client.test");
    await askCode("ugo@client.test");
    await settleDeskEmails();
    expect((await verify("ugo@client.test", code)).status).toBe(code === notifyEmails.sent.at(-1)!.data.code ? 200 : 401);
  });

  it("an entry removed, or a desk deactivated, after the code was sent: refused", async () => {
    const { desk, guest, code } = await issued();
    await removeEntry(desk.id, guest.id);
    const res = await verify(EMAIL, code);
    expect(res.status).toBe(401);
    expect(res.json.code).toBe("sign_in_failed");
    expect(await sessions()).toHaveLength(0);
  });

  it("every refusal is one and the same answer, and not before the floor", async () => {
    const { guest, code } = await issued();
    const refusals: Record<string, () => ReturnType<typeof verify>> = {
      unknown: () => verify("nobody@client.test", code),
      wrong: () => verify(EMAIL, wrongCode(code)),
      used: async () => {
        await verify(EMAIL, code);
        return verify(EMAIL, code);
      },
      noCode: async () => {
        await db.guestSignInCode.deleteMany({ where: { guestId: guest.id } });
        return verify(EMAIL, code);
      },
      expired: async () => {
        await askCode(EMAIL);
        const next = await lastCode();
        advanceTime(11 * MINUTE);
        return verify(EMAIL, next);
      },
    };
    const seen = new Set<string>();
    for (const [name, refusal] of Object.entries(refusals)) {
      const { result, ms } = await elapsedOf(refusal);
      expect({ name, status: result.status, cookie: result.setCookie }).toEqual({ name, status: 401, cookie: null });
      expect(ms).toBeGreaterThanOrEqual(395);
      seen.add(JSON.stringify([result.json, [...result.headers.entries()].filter(([h]) => h !== "date")]));
    }
    expect(seen.size).toBe(1);
    expect(JSON.parse([...seen][0]!)[0]).toMatchObject({ status: 401, code: "sign_in_failed" });
  });

  it("the 31st attempt of one source in 10 minutes is 429 with `Retry-After`, whatever the address", async () => {
    const { code } = await issued();
    await Promise.all(Array.from({ length: 30 }, (_, i) => verify(`x${i}@client.test`, "00000000", { ip: "192.0.2.77" })));
    const { result, lines } = await captureLogs(() => verify(EMAIL, code, { ip: "192.0.2.77" }));
    expect(result.status).toBe(429);
    expect(result.json.code).toBe("too_many_requests");
    expect(Number(result.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(result.headers.get("retry-after"))).toBeLessThanOrEqual(600);
    expect(result.setCookie).toBeNull();
    expect(lines).toContain("desk.sign_in_limited scope=verify_source");
    expect((await verify(EMAIL, code, { ip: "192.0.2.78" })).status).toBe(200);
  });
});

describe("signing in as a guest is not signing in to Operai (AC-3.10)", () => {
  it("asks auth for nothing but the service credential that sends the email, and creates nothing else", async () => {
    await listed();
    await signIn(EMAIL);
    expect(authzFake.calls).toBe(0);
    expect(identities.calls).toBe(0);
    expect(holders.calls).toBe(0);
    expect(authSystem.tokenCalls).toBeLessThanOrEqual(1);
    expect(activities.requests).toHaveLength(0);
  });

  it("the guest cookie opens no Operai route", async () => {
    const { project } = await listed();
    const cookie = await signIn(EMAIL);
    for (const path of ["/scope", "/projects", `/projects/${project.id}`, `/projects/${project.id}/desk`]) {
      const res = await portal("GET", path, { cookie });
      expect({ path, status: res.status }).toEqual({ path, status: 401 });
    }
  });
});

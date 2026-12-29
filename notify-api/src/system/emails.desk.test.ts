/**
 * The two emails a service desk guest gets, `desk_access` and `desk_sign_in_code`
 * (specs/20261221-service-desk-portal T2; AC-2.4, AC-3.1, AC-8.2; plan § notify-api: templates and policy, R-N4, R-B7),
 * and the title guests see that they carry (T28; AC-10.1, AC-10.4, AC-10.8, AC-10.9; plan § The title guests see).
 *
 * Every test goes through POST /system/emails with the PRODUCTION template table (nothing injected but the service
 * credential). Real Postgres, only a database ending in `_test`; `@/lib/resend` is module-mocked, so nothing leaves
 * the process.
 */

import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { Hono } from "hono";
import { env } from "@/lib/env";
import { assertTestDatabase } from "@/test-support/testDatabase";
import { createSystemAuthMiddleware } from "./systemAuth.middleware";

const databaseUrl = assertTestDatabase();

type ResendInput = { to: string; subject: string; html: string; idempotencyKey?: string; senderName?: string };
type ResendResult = { ok: true; providerId: string } | { ok: false; error: string };
let resendCalls: ResendInput[] = [];
let resendImpl: (input: ResendInput) => Promise<ResendResult> = async () => ({ ok: true, providerId: "re_fake" });
mock.module("@/lib/resend", () => ({
  sendEmail: (input: ResendInput) => {
    resendCalls.push(input);
    return resendImpl(input);
  },
}));

const { PrismaClient } = await import("@/lib/generated/prisma/client");
const { PrismaPg } = await import("@prisma/adapter-pg");
const testDb = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
mock.module("@/lib/db", () => ({ db: testDb }));

const { createSystemEmailsRouter } = await import("./emails.routes");

const SERVICE_AUD = "operai-system-emails-desk-test";
const KID = "emails-desk-kid";
const keyPair = await generateKeyPair("RS256");
const localJwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: KID, alg: "RS256", use: "sig" }],
});
const PROJECTS = "system:projects-api";
const token = (sub: string) =>
  new SignJWT({ scope: "emails.send" })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuedAt()
    .setIssuer(env.AUTH_ISSUER)
    .setAudience(SERVICE_AUD)
    .setSubject(sub)
    .setExpirationTime("5m")
    .sign(keyPair.privateKey);

const PORTAL = "https://desk.example.test";
const PREFIX = "emails-desk-test";
const GUEST = `${PREFIX}-guest@client.example`;

const ORIGINAL = { EMAIL_ENABLED: env.EMAIL_ENABLED, DESK_PORTAL_URL: env.DESK_PORTAL_URL };

/** The router as production builds it: the template table and the portal address come from the module and the env. */
const buildApp = (deskPortalUrl: string | undefined = PORTAL) => {
  env.EMAIL_ENABLED = true;
  env.DESK_PORTAL_URL = deskPortalUrl;
  const app = new Hono();
  app.route(
    "/",
    createSystemEmailsRouter(createSystemAuthMiddleware({ scope: "emails.send", jwks: localJwks, audience: SERVICE_AUD })),
  );
  return app;
};

const post = async (app: Hono, body: unknown, sub = PROJECTS) =>
  app.request("/system/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${await token(sub)}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

type Answer = { deliveryId?: string; status: string; reason?: string; error?: string; code?: string };
const answer = async (res: Response) => (await res.json()) as Answer;

const accessBody = (overrides: Record<string, unknown> = {}) => ({
  to: GUEST,
  template: "desk_access",
  data: { deskName: "Portal Rewrite" },
  ...overrides,
});
const codeBody = (overrides: Record<string, unknown> = {}) => ({
  to: GUEST,
  template: "desk_sign_in_code",
  data: { code: "04820193", validMinutes: 10 },
  ...overrides,
});

const rows = () =>
  testDb.emailDelivery.findMany({
    where: { OR: [{ template: { startsWith: "desk_" } }, { to: { contains: PREFIX } }] },
    orderBy: { createdAt: "asc" },
  });

afterEach(async () => {
  env.EMAIL_ENABLED = ORIGINAL.EMAIL_ENABLED;
  env.DESK_PORTAL_URL = ORIGINAL.DESK_PORTAL_URL;
  resendCalls = [];
  resendImpl = async () => ({ ok: true, providerId: "re_fake" });
  await testDb.emailDelivery.deleteMany({
    where: { OR: [{ template: { startsWith: "desk_" } }, { to: { contains: PREFIX } }] },
  });
});

describe("desk_access (AC-2.4)", () => {
  it("is sent to the address, names the desk and links to notify-api's own DESK_PORTAL_URL", async () => {
    const res = await post(buildApp(), accessBody());

    expect(res.status).toBe(200);
    expect(await answer(res)).toMatchObject({ status: "sent" });
    expect(resendCalls).toHaveLength(1);
    expect(resendCalls[0]!.to).toBe(GUEST);
    expect(resendCalls[0]!.html).toContain("Portal Rewrite");
    expect(resendCalls[0]!.html).toContain(`href="${PORTAL}/"`);
    // The address is where the email goes, never part of what it says.
    expect(resendCalls[0]!.html).not.toContain(GUEST);
  });
});

describe("no address is kept for a guest email (R-A2)", () => {
  it("desk_access: the delivery row has a NULL `to`", async () => {
    const res = await post(buildApp(), accessBody());

    const { deliveryId } = await answer(res);
    const row = await testDb.emailDelivery.findUniqueOrThrow({ where: { id: deliveryId! } });
    expect(row.to).toBeNull();
    expect(row.template).toBe("desk_access");
    expect(row.status).toBe("sent");
  });

  it("every other template keeps its `to`, as before", async () => {
    const to = `${PREFIX}-invitee@example.com`;
    const res = await post(buildApp(), {
      to,
      template: "invitation",
      data: { inviteUrl: "https://auth.example.test/invite", inviterName: "Admin", expiresAt: "2026-07-16T10:00:00Z" },
    });

    const { deliveryId } = await answer(res);
    expect((await testDb.emailDelivery.findUniqueOrThrow({ where: { id: deliveryId! } })).to).toBe(to);
  });
});

describe("a provider error never carries the address anywhere (R-N4)", () => {
  const SENTINEL = `${PREFIX}-sentinel@client.example`;
  const PROVIDER_TEXT = `Invalid \`to\` field: ${SENTINEL} is on the suppression list`;

  /** Everything written to any console channel or straight to the process streams while `run` is in flight. */
  const captured = async (run: () => Promise<void>): Promise<string> => {
    const written: string[] = [];
    const keep = (...args: unknown[]) => {
      written.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(JSON.stringify(a)))).join(" "));
    };
    const spies = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) =>
      spyOn(console, m).mockImplementation(keep),
    );
    const streams = [process.stdout, process.stderr].map((stream) =>
      spyOn(stream, "write").mockImplementation((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      }),
    );
    try {
      await run();
    } finally {
      for (const spy of [...spies, ...streams]) spy.mockRestore();
    }
    return written.join("\n");
  };

  for (const [template, body] of [
    ["desk_access", accessBody({ to: SENTINEL, idempotencyKey: "desk-access:d1:g1:1" })],
    ["desk_sign_in_code", codeBody({ to: SENTINEL, idempotencyKey: "desk-code:c1" })],
  ] as const) {
    it(`${template}: stored, answered and logged as the closed code send_failed`, async () => {
      resendImpl = async () => ({ ok: false, error: PROVIDER_TEXT });
      const app = buildApp();
      let text = "";

      const logs = await captured(async () => {
        const res = await post(app, body);
        expect(res.status).toBe(200);
        text = await res.text();
      });

      expect(JSON.parse(text)).toMatchObject({ status: "failed", error: "send_failed" });
      expect(text).not.toContain(SENTINEL);
      // The capture works: the route's own caller line is in it.
      expect(logs).toContain("caller=system:projects-api");
      expect(logs).not.toContain(SENTINEL);
      expect(logs).not.toContain("suppression");
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ template, status: "failed", error: "send_failed", to: null });
      expect(JSON.stringify(stored)).not.toContain(SENTINEL);
    });
  }
});

describe("only projects-api sends a guest email, and only to an address it holds", () => {
  const OTHERS = ["system:auth", "system:refund-api", "system:notify-api"];

  for (const [template, body] of [
    ["desk_access", accessBody()],
    ["desk_sign_in_code", codeBody()],
  ] as const) {
    it(`${template}: another caller is 403 template_not_allowed; nothing is written or sent`, async () => {
      for (const sub of OTHERS) {
        const res = await post(buildApp(), body, sub);
        expect(res.status).toBe(403);
        expect((await answer(res)).code).toBe("template_not_allowed");
      }
      expect(resendCalls).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
    });

    it(`${template}: a recipientId is 400, alone or beside \`to\`; nothing is written or sent`, async () => {
      const { to: _to, ...withoutTo } = body;
      const alone = await post(buildApp(), { ...withoutTo, recipientId: "user_1" });
      expect(alone.status).toBe(400);
      expect((await answer(alone)).code).toBe("recipient_id_not_allowed");
      expect((await post(buildApp(), { ...body, recipientId: "user_1" })).status).toBe(400);
      expect(resendCalls).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
    });
  }
});

describe("desk_sign_in_code (AC-3.1)", () => {
  it("sends the code and how long it is valid, with the portal link; the delivery row has no address and no code", async () => {
    const res = await post(buildApp(), codeBody());

    expect(res.status).toBe(200);
    const { deliveryId, status } = await answer(res);
    expect(status).toBe("sent");
    expect(resendCalls).toHaveLength(1);
    const { html, subject, to } = resendCalls[0]!;
    expect(to).toBe(GUEST);
    expect(html).toContain("04820193");
    expect(html).toContain("10 minutes");
    expect(html).toContain(`href="${PORTAL}/"`);
    // A code must not show in an inbox list: not in the subject, not in the preview line.
    expect(subject).not.toContain("04820193");
    expect(html.slice(0, html.indexOf("<table"))).not.toContain("04820193");
    const row = await testDb.emailDelivery.findUniqueOrThrow({ where: { id: deliveryId! } });
    expect(row.to).toBeNull();
    expect(JSON.stringify(row)).not.toContain("04820193");
  });
});

describe("closed data: anything else is 400 and nothing is written or sent", () => {
  const BAD: readonly (readonly [string, Record<string, unknown>])[] = [
    ["access: no deskName", accessBody({ data: {} })],
    ["access: empty deskName", accessBody({ data: { deskName: "" } })],
    ["access: deskName over 200", accessBody({ data: { deskName: "a".repeat(201) } })],
    ["access: a NUL in deskName", accessBody({ data: { deskName: "a\u0000b" } })],
    ["access: a caller's link", accessBody({ data: { deskName: "D", url: "https://evil.example" } })],
    ["code: 7 digits", codeBody({ data: { code: "1234567", validMinutes: 10 } })],
    ["code: 9 digits", codeBody({ data: { code: "123456789", validMinutes: 10 } })],
    ["code: letters", codeBody({ data: { code: "1234567a", validMinutes: 10 } })],
    ["code: a trailing newline", codeBody({ data: { code: "12345678\n", validMinutes: 10 } })],
    ["code: a number", codeBody({ data: { code: 12345678, validMinutes: 10 } })],
    ["code: another validity", codeBody({ data: { code: "12345678", validMinutes: 60 } })],
    ["code: a caller's link", codeBody({ data: { code: "12345678", validMinutes: 10, url: "https://evil.example" } })],
  ];

  for (const [name, body] of BAD) {
    it(name, async () => {
      const res = await post(buildApp(), body);

      expect(res.status).toBe(400);
      expect(resendCalls).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
    });
  }
});

describe("English only (AC-8.2, D53)", () => {
  /** Words the Italian half of these emails had: subject, preview line, heading, body, button and footer. */
  const ITALIAN = /\b(accesso|accedere|inserisci|codice|minuti|apri|puoi|italiano|messaggio)\b/i;

  for (const [body, subject, text, once] of [
    [accessBody(), "Access to the service desk", "You can now sign in to the service desk", "Open the service desk"],
    [codeBody(), "Your sign-in code", "Enter this code to sign in to the service desk", "04820193"],
  ] as const) {
    it(`${body.template}: subject, preview line, body and footer`, async () => {
      await post(buildApp(), body);

      const sent = resendCalls[0]!;
      expect(sent.subject).toBe(subject);
      expect(sent.html).toContain('<html lang="en"');
      // The body itself, after the frame's title and preview line.
      expect(sent.html.slice(sent.html.indexOf("<table"))).toContain(text);
      expect(sent.html.split(once)).toHaveLength(2);
      expect(sent.html).not.toMatch(ITALIAN);
    });
  }
});

describe("no DESK_PORTAL_URL (R-B7)", () => {
  for (const body of [accessBody({ idempotencyKey: "desk-access:d1:g1:2" }), codeBody({ idempotencyKey: "desk-code:c2" })]) {
    it(`${body.template}: 200 skipped / not_configured; no row, nothing sent`, async () => {
      // Built exactly as production builds it, with the env variable absent.
      env.EMAIL_ENABLED = true;
      env.DESK_PORTAL_URL = undefined;
      const router = new Hono();
      router.route(
        "/",
        createSystemEmailsRouter(
          createSystemAuthMiddleware({ scope: "emails.send", jwks: localJwks, audience: SERVICE_AUD }),
        ),
      );

      const res = await post(router, body);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "skipped", reason: "not_configured" });
      expect(resendCalls).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
    });
  }
});

describe("the same idempotency key sends once", () => {
  for (const [body, key] of [
    [accessBody(), "desk-access:d1:g1:3"],
    [codeBody(), "desk-code:c3"],
  ] as const) {
    it(`${body.template}: the repeat answers the first deliveryId and sends nothing`, async () => {
      const app = buildApp();
      const first = await answer(await post(app, { ...body, idempotencyKey: key }));
      const second = await answer(await post(app, { ...body, idempotencyKey: key }));

      expect(second).toEqual({ deliveryId: first.deliveryId!, status: "sent" });
      expect(resendCalls).toHaveLength(1);
      expect(resendCalls[0]!.idempotencyKey).toBe(`system:projects-api:${key}`);
      expect(await rows()).toHaveLength(1);
    });
  }
});

/**
 * A guest's address is what a desk's list accepts (plan § API contracts "Address shape": a local part of unquoted
 * atoms), which is wider than the rule the suite's other templates put on `to`. Refused here, a listed guest would
 * never get the access email or a code (AC-2.4, AC-3.1).
 */
describe("the addresses a desk's list can hold", () => {
  const LISTABLE = [
    "r&d@client.example",
    "a!b#c$d%e'f*g+h/i=j?k^l_m{n|o}p~q-r@client.example",
    "Mario.Rossi@Client.Example",
    "a@client.xn--p1ai",
    `${"a".repeat(64)}@client.example`,
  ];
  const NOT_AN_ADDRESS = [
    "a@client.example,b@client.example",
    "a,b@client.example",
    "a b@client.example",
    "Name <a@client.example>",
    '"a"@client.example',
    "a@b@client.example",
    ".a@client.example",
    "a.@client.example",
    "a..b@client.example",
    `${"a".repeat(65)}@client.example`,
    "a@client",
    "a@client.example\nBcc: x@evil.example",
    "a@client.example\n",
    "é@client.example",
    `a@${"b".repeat(250)}.example`,
  ];

  for (const body of [accessBody(), codeBody()]) {
    it(`${body.template}: every listable address is sent to, as it is`, async () => {
      for (const to of LISTABLE) {
        const res = await post(buildApp(), { ...body, to });
        expect(`${to} ${res.status}`).toBe(`${to} 200`);
      }
      expect(resendCalls.map((c) => c.to)).toEqual(LISTABLE);
    });

    it(`${body.template}: anything that is not one address is 400, and the answer does not repeat it`, async () => {
      for (const to of NOT_AN_ADDRESS) {
        const res = await post(buildApp(), { ...body, to });
        expect(`${JSON.stringify(to)} ${res.status}`).toBe(`${JSON.stringify(to)} 400`);
        expect(await res.text()).not.toContain("client.example");
      }
      expect(resendCalls).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
    });
  }

  it("the other templates keep their own rule for `to`", async () => {
    const res = await post(buildApp(), {
      to: "r&d@client.example",
      template: "invitation",
      data: { inviteUrl: "https://auth.example.test/invite", inviterName: "Admin", expiresAt: "2026-07-16T10:00:00Z" },
    });

    expect(res.status).toBe(400);
  });
});

// ─── The title guests see (T28) ──────────────────────────────────────────────

const DEFAULT_TITLE = "Service desk WellD";

const withTitle = (body: ReturnType<typeof accessBody> | ReturnType<typeof codeBody>, title: unknown) => ({
  ...body,
  data: { ...body.data, title },
});

const both = () => [accessBody(), codeBody()] as const;

/** The name in the header band's cell and the one in the brand line under the footer. */
const headerCell = (html: string) => html.match(/<td style="([^"]*font-size: 20px; font-weight: 800[^"]*)">([^<]*)<\/td>/);
const brandLine = (html: string) => html.match(/<p style="(margin: 12px 0 0;[^"]*)">([^<]*)<\/p>/);
const shows = (html: string) => [headerCell(html)?.[2], brandLine(html)?.[2]];
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

const sendOne = async (body: unknown): Promise<ResendInput> => {
  const res = await post(buildApp(), body);
  expect(await answer(res)).toMatchObject({ status: "sent" });
  expect(res.status).toBe(200);
  return resendCalls.at(-1)!;
};

describe("the title in both guest emails (AC-8.2, AC-10.8, AC-10.9)", () => {
  for (const body of both()) {
    it(`${body.template}: once in the header, once in the footer, as the sender name; subject and recipient unchanged`, async () => {
      const without = await sendOne(body);
      const sent = await sendOne(withTitle(body, "Acme Helpdesk"));

      expect(shows(sent.html)).toEqual(["Acme Helpdesk", "Acme Helpdesk"]);
      expect(count(sent.html, "Acme Helpdesk")).toBe(2);
      expect(sent.senderName).toBe("Acme Helpdesk");
      expect(sent.subject).toBe(without.subject);
      expect(sent.to).toBe(GUEST);
    });

    it(`${body.template}: without a title it is "Service desk WellD"`, async () => {
      const sent = await sendOne(body);

      expect(shows(sent.html)).toEqual([DEFAULT_TITLE, DEFAULT_TITLE]);
      expect(sent.senderName).toBe(DEFAULT_TITLE);
    });

    it(`${body.template}: markup and an address in a title are text, with no element and no link (AC-10.4)`, async () => {
      const sent = await sendOne(withTitle(body, '<b>x</b> https://x.test "&\''));
      const escaped = "&lt;b&gt;x&lt;/b&gt; https://x.test &quot;&amp;&#39;";

      expect(shows(sent.html)).toEqual([escaped, escaped]);
      expect(sent.html).not.toContain("<b>");
      expect(count(sent.html, "https://x.test")).toBe(2);
      const hrefs = [...sent.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
      expect(new Set(hrefs)).toEqual(new Set([`${PORTAL}/`]));
    });

    it(`${body.template}: the direction characters are left out of header and footer`, async () => {
      const marks = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map((c) =>
        String.fromCodePoint(c),
      );
      const sent = await sendOne(withTitle(body, `${marks.join("")}Acme 👩\u200d💻${marks.join("")}`));

      // The joined emoji keeps its joiner: only the direction characters go.
      expect(shows(sent.html)).toEqual(["Acme 👩\u200d💻", "Acme 👩\u200d💻"]);
      for (const mark of marks) expect(sent.html).not.toContain(mark);
    });

    it(`${body.template}: a title of nothing but direction characters shows as nothing, never as another name`, async () => {
      const sent = await sendOne(withTitle(body, "\u202e\u2066"));

      expect(shows(sent.html)).toEqual(["", ""]);
      expect(sent.html).not.toContain("Operai");
    });

    it(`${body.template}: a long title is whole, and may break inside a word`, async () => {
      const long = "W".repeat(120);
      const sent = await sendOne(withTitle(body, long));

      expect(shows(sent.html)).toEqual([long, long]);
      for (const style of [headerCell(sent.html)![1], brandLine(sent.html)![1]]) {
        expect(style).toContain("overflow-wrap: anywhere;");
        expect(style).toContain("word-break: break-word;");
      }
    });

    it(`${body.template}: a title of 60 emoji is accepted and whole`, async () => {
      const emoji = "🙂".repeat(60);
      const sent = await sendOne(withTitle(body, emoji));

      expect(shows(sent.html)).toEqual([emoji, emoji]);
      expect(sent.senderName).toBe(emoji);
    });

    for (const [what, title] of [
      ["empty", ""],
      ["121 units", "a".repeat(121)],
      ["null", null],
      ["a number", 7],
      ["a NUL", "a\u0000b"],
    ] as const) {
      it(`${body.template}: a title that is ${what} is 400 and nothing is written or sent`, async () => {
        const res = await post(buildApp(), withTitle(body, title));

        expect(res.status).toBe(400);
        expect(resendCalls).toHaveLength(0);
        expect(await rows()).toHaveLength(0);
      });
    }
  }

  it("the title is in no log line and no delivery row, sent or failed", async () => {
    const SECRET = "Zebra-Title-Sentinel";
    const written: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...args: unknown[]) => void written.push(args.map(String).join(" "))),
    );
    try {
      await post(buildApp(), withTitle(accessBody({ idempotencyKey: "desk-access:d1:g1:9" }), SECRET));
      resendImpl = async () => ({ ok: false, error: `bad from: ${SECRET}` });
      const res = await post(buildApp(), withTitle(codeBody({ idempotencyKey: "desk-code:c9" }), SECRET));
      expect(await res.text()).not.toContain(SECRET);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(resendCalls).toHaveLength(2);
    expect(written.join("\n")).not.toContain(SECRET);
    expect(JSON.stringify(await rows())).not.toContain(SECRET);
  });
});

describe("only the two guest emails can name their sender", () => {
  const invitation = (extra: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => ({
    to: `${PREFIX}-invitee@example.com`,
    template: "invitation",
    data: { inviteUrl: "https://app.example/invite/1", inviterName: "Ada", expiresAt: "2026-11-20T10:00:00Z", ...data },
    ...extra,
  });

  it("another template sends none, whatever the caller puts in the body", async () => {
    const app = buildApp();
    await post(app, invitation(), "system:auth");
    await post(app, invitation({ senderName: "Evil", from: "evil@evil.example", fromName: "Evil" }, { title: "Evil" }), "system:auth");

    expect(resendCalls).toHaveLength(2);
    expect(Object.keys(resendCalls[1]!).sort()).toEqual(["html", "subject", "to"]);
    expect(resendCalls[1]).toEqual(resendCalls[0]!);
  });

  for (const body of both()) {
    it(`${body.template}: a sender named beside \`data\` is ignored`, async () => {
      const sent = await sendOne({ ...body, senderName: "Evil", from: "evil@evil.example" });

      expect(sent.senderName).toBe(DEFAULT_TITLE);
      expect(Object.keys(sent).sort()).toEqual(["html", "senderName", "subject", "to"]);
    });
  }
});

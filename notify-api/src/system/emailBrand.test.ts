import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { EMAIL_COLORS, TAGLINE, paragraph, renderFrame } from "./emailLayout";
import { renderEmailTemplate, type EmailTemplateName, type EmailTemplateRequest } from "./emailTemplates";

// Whose name an email carries (specs/20261221-service-desk-portal T27, T28, D49, D50). A desk guest does not know
// Operai: the two guest emails carry the desk's title in the header and the footer, "Service desk WellD" when none is
// sent (emails.desk.test.ts has the titles). Every other email stays as it was.

const BRAND = "Service desk WellD";
const CONTEXT = { appBaseUrl: "https://app.example", deskPortalUrl: "https://desk.example" };

const DESK: EmailTemplateRequest[] = [
  { template: "desk_access", data: { deskName: "Portal Rewrite" } },
  { template: "desk_sign_in_code", data: { code: "04820193", validMinutes: 10 } },
];

const invitation = { inviteUrl: "https://auth.example/invite?id=1", inviterName: "Ada", expiresAt: "2026-11-20T10:00:00Z" };
const decidedAt = "2026-11-02T08:30:00Z";

// SHA-256 of `subject \n html`, recorded from the frame as it was before D49. A change of any other email is a
// decision of its own: record its new hash there, never to make this task's frame change pass.
// `Record<Exclude<…>>`: a new template does not compile until it says which name it carries.
const UNCHANGED = {
  invitation: [["", { template: "invitation", data: invitation }, "3b50ae72b7e010a93c5996b6cdd6d5d7e4cdf0e096b8b6803f091e0434d00836"]],
  invitation_resend: [["", { template: "invitation_resend", data: invitation }, "ab9618aa87f5038d5f9007b863de7b3d73a1c5a4a6d8f5d71dd631a20df121b7"]],
  refund_batch_compiled: [
    ["", { template: "refund_batch_compiled", data: { batchUrl: "https://app.example/refund/batches/b1", batchReference: "B-1", cutoff: "2026-11-01T00:00:00Z", generatedAt: decidedAt, requestCount: 4 } }, "6e848b04c923859678abcc73602c32966316dbff41d7914338d80da8a7d24c0a"],
  ],
  refund_decision_approved: [
    ["", { template: "refund_decision_approved", data: { requestUrl: "https://app.example/refund/requests/r1", decidedAt, approvedTotals: [{ currency: "CHF", amountCents: 12_345 }, { currency: "EUR", amountCents: 5 }] } }, "241ca3d91cbbcb2161e893750eeaa568d9305b4012c2a9923c6ada8d9082a6e3"],
  ],
  refund_decision_rejected: [["", { template: "refund_decision_rejected", data: { requestUrl: "https://app.example/refund/requests/r1", decidedAt } }, "7f65f44cfaace6ac6d3a0a080dd16898518a348e3e323942f38d1ff2606f09da"]],
  notification_notice: [
    ["a known tool", { template: "notification_notice", data: { title: "Deal won", body: "Acme signed.", originApp: "crm", appBaseUrl: "https://app.example", href: "/crm/deals/d1" } }, "f81dfcef032fd5597334d87d0e33a34b1e60d1485174f6ba30b838d9c6e52a32"],
    ["no tool, no link", { template: "notification_notice", data: { title: "Note", body: "Body.", originApp: "other", appBaseUrl: "https://app.example/" } }, "950274851c100604116f28f423066a3b2ea43f3e33e0287e6472ee5471eb74a6"],
  ],
  legal_entity_change: [
    ["a save with an IBAN", { template: "legal_entity_change", data: { entity: "welld_ch", action: "save", version: 3, restoredFrom: null, storedAt: decidedAt, actorEmail: "ada@example.com", protectedChanged: ["iban", "legalName"], otherChanged: ["address.it"], iban: { old: { state: "none" }, new: { state: "tail", last4: "1234" } } } }, "09ea9ed21fb57023de66a7c21a5c0084823fb861fb12fd522ad5b9cf0fd82a60"],
    ["a restore with no address", { template: "legal_entity_change", data: { entity: "welld_it", action: "restore", version: 4, restoredFrom: 2, storedAt: "2026-07-02T08:30:00Z", actorEmail: null, protectedChanged: ["vatNumber"], otherChanged: [] } }, "8d54340bb281b9ba7ac8a39dab35379dced733d94fad1056c6ecbd9fda1ba1b0"],
  ],
} satisfies Record<
  Exclude<EmailTemplateName, "desk_access" | "desk_sign_in_code">,
  readonly (readonly [string, EmailTemplateRequest, string])[]
>;

const digest = (request: EmailTemplateRequest): string => {
  const { subject, html } = renderEmailTemplate(request, CONTEXT);
  return createHash("sha256").update(`${subject}\n${html}`).digest("hex");
};

describe("every email that is not a guest's is byte for byte as before (D49)", () => {
  for (const [template, cases] of Object.entries(UNCHANGED)) {
    for (const [variant, request, hash] of cases) {
      it(`${template}${variant === "" ? "" : `: ${variant}`}`, () => {
        expect(digest(request)).toBe(hash);
      });
    }
  }
});

/** What a reader of the message sees: the text between the tags, the title and the preview line included. */
const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/&middot;/g, "·").replace(/\s+/g, " ");

const headerName = (html: string) => html.match(new RegExp(`<td style="([^"]*)">${BRAND}</td>`));
const footerName = (html: string) => html.match(new RegExp(`<p style="([^"]*)">${BRAND}</p>`));

/** WCAG 2.x relative luminance and contrast ratio. */
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};
const colorOf = (style: string): string => style.match(/(?:^|; )color: (#[0-9a-f]{6})/)![1]!;

describe.each(DESK.map((request) => [request.template, request] as const))("%s with no title says Service desk WellD (D49, D50)", (_name, request) => {
  const { html, subject } = renderEmailTemplate(request, CONTEXT);

  it("in the header and in the footer", () => {
    expect(headerName(html)).not.toBeNull();
    expect(footerName(html)).not.toBeNull();
    expect(html.indexOf(headerName(html)![0])).toBeLessThan(html.indexOf("<h1"));
    expect(html.indexOf(footerName(html)![0])).toBeGreaterThan(html.indexOf("<h1"));
  });

  it("and no Operai and no suite tagline that a reader sees", () => {
    for (const seen of [subject, visibleText(html)]) {
      expect(seen).not.toMatch(/operai/i);
      expect(seen).not.toContain(TAGLINE);
      expect(seen).not.toMatch(/craftspeople/i);
    }
  });

  it("with no tool label beside the name, which would say service desk twice", () => {
    const band = html.slice(html.indexOf(`bgcolor="${EMAIL_COLORS.ink}"`), html.indexOf('<tr><td height="4"'));
    expect(band.match(/<td/g)).toHaveLength(1); // the name's own cell (the band's `<td` precedes the slice)
    expect(visibleText(`<x ${band}`).trim()).toBe(BRAND);
  });

  it("email-safe: presentation tables, no external request, readable on both backgrounds", () => {
    const tables = html.match(/<table[^>]*>/g)!;
    for (const table of tables) expect(table).toContain('role="presentation"');
    expect(html).not.toMatch(/<img|<link|<script|<style|@import|url\(/i);
    expect(html).not.toMatch(/\ssrc=/i);
    expect(contrast(colorOf(headerName(html)![1]!), EMAIL_COLORS.ink)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colorOf(footerName(html)![1]!), EMAIL_COLORS.page)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("a frame's own brand is text, never markup", () => {
  it("is escaped in the header and in the footer", () => {
    const html = renderFrame({ lang: "en", title: "t", preheader: "p", brand: '<img src=x onerror="a">&', body: [paragraph("b")], footer: [] });

    expect(html).not.toContain("<img");
    expect(html.split("&lt;img src=x onerror=&quot;a&quot;&gt;&amp;")).toHaveLength(3);
  });

  // The long-word break is the brand's alone: the Operai frame stays as it is (the hashes above).
  it("breaks a long word only where it has one", () => {
    const frame = { lang: "en", title: "t", preheader: "p", body: [paragraph("b")], footer: [] } as const;

    expect(renderFrame(frame)).not.toMatch(/word-break|overflow-wrap/);
    expect(renderFrame({ ...frame, brand: "Acme" }).match(/overflow-wrap: anywhere;/g)).toHaveLength(2);
  });
});

/**
 * The address of a desk guest (specs/20261221-service-desk-portal T8; plan § API contracts, "Address shape"): one rule for adding
 * to a list and for signing in, and the same local part notify-api accepts, so a listed guest can always be sent a code.
 */
import { describe, expect, it } from "bun:test";
import { GuestEmailSchema } from "./guestEmail";

const accepts = (value: unknown) => GuestEmailSchema.safeParse(value).success;
const parsed = (value: string) => GuestEmailSchema.parse(value);

describe("GuestEmailSchema: what is accepted, and how it is stored", () => {
  it("trims and lower-cases", () => {
    expect(parsed("  Tess.Guest@Client.TEST \n")).toBe("tess.guest@client.test");
  });

  it.each([
    "a@client.test",
    "tess.guest@client.test",
    "r&d@client.test",
    "o'brien+desk@sub.client.test",
    "!#$%&'*+/=?^_{|}~-@client.test",
    `${"a".repeat(64)}@client.test`,
  ])("accepts %s", (email) => {
    expect(accepts(email)).toBe(true);
  });

  it.each([
    "",
    "no-at-sign",
    "@client.test",
    "a@",
    "a@nodot",
    "a@b@client.test",
    ".a@client.test",
    "a.@client.test",
    "a..b@client.test",
    `${"a".repeat(65)}@client.test`,
    'quoted"@client.test',
    '"a b"@client.test',
    "a b@client.test",
    "a,b@client.test",
    "a;b@client.test",
    "a<b>@client.test",
    "(c)a@client.test",
    "a\\b@client.test",
    "a:b@client.test",
    "a[1]@client.test",
    "a`b@client.test",
    "tab\t@client.test",
    "nul\u0000@client.test",
    "line@client.test\r\nBcc: x@evil.test",
    "ünï@client.test",
    `${"a".repeat(60)}@${"b".repeat(200)}.test`,
  ])("refuses %j", (email) => {
    expect(accepts(email)).toBe(false);
  });

  it("refuses a character that only BECOMES ascii when lower-cased (the Kelvin sign is not a k)", () => {
    expect("\u212A".toLowerCase()).toBe("k");
    expect(accepts("\u212Aim@client.test")).toBe(false);
    expect(accepts("kim@client\u212A.test")).toBe(false);
  });

  it.each([[3], [null], [undefined], [["a@client.test"]], [{ email: "a@client.test" }]])("refuses a non-string %j", (value) => {
    expect(accepts(value)).toBe(false);
  });

  it("never repeats the value in a message", () => {
    const result = GuestEmailSchema.safeParse("sentinel..address@client.test");
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain("sentinel");
  });
});

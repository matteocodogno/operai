/**
 * The sender name of the desk guests' emails (specs/20261221-service-desk-portal T28; D50, plan § The sender name).
 *
 * Text a colleague typed becomes part of the `from` of every guest email, so the property held here is not about the
 * examples: whatever the text, the address is notify-api's own, byte for byte, and there is nothing in the string that
 * a reader could take for a second address, a recipient or a header.
 */

import { describe, expect, it, spyOn } from "bun:test";
import { fromWithSenderName } from "./senderName";

const ADDRESS = "no-reply@operai.example.test";
const DEFAULT_TITLE = "Service desk WellD";

/** U+061C, U+200E, U+200F, U+202A..U+202E, U+2066..U+2069: built from code points so no editor hides one here. */
const DIRECTION = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map((c) =>
  String.fromCodePoint(c),
);
const CONTROLS = [...Array.from({ length: 32 }, (_, i) => i), 0x7f, ...Array.from({ length: 32 }, (_, i) => 0x80 + i), 0x2028, 0x2029].map(
  (c) => String.fromCodePoint(c),
);

describe("the form of `from`", () => {
  it("letters, digits and spaces: Name <address>", () => {
    expect(fromWithSenderName(ADDRESS, DEFAULT_TITLE)).toBe(`${DEFAULT_TITLE} <${ADDRESS}>`);
    expect(fromWithSenderName(ADDRESS, "Città Desk 24")).toBe(`Città Desk 24 <${ADDRESS}>`);
  });

  for (const name of ["Acme, support", "Acme; support", "Acme: support", "Acme.", "(Acme)", "S&A", "Desk 🙂", "a'b", "a\u00a0b"]) {
    it(`anything else is quoted: ${JSON.stringify(name)}`, () => {
      expect(fromWithSenderName(ADDRESS, name)).toBe(`"${name}" <${ADDRESS}>`);
    });
  }

  it('the five characters that could end a name are their full-width twins', () => {
    expect(fromWithSenderName(ADDRESS, 'a"b\\c<d>e@f')).toBe(`"a＂b＼c＜d＞e＠f" <${ADDRESS}>`);
    expect(fromWithSenderName(ADDRESS, '"""@@@<<<>>>\\\\\\')).toBe(`"＂＂＂＠＠＠＜＜＜＞＞＞＼＼＼" <${ADDRESS}>`);
  });

  // An RFC 2047 encoded word holds none of the five: a mail program that decodes it between quotes would show whatever
  // it spells, a second address or a direction override included.
  for (const [what, title, name] of [
    ["an encoded word", "=?utf-8?q?=3Cceo=40bank.example=3E?=", "＝?utf-8?q?=3Cceo=40bank.example=3E?="],
    ["doubled", "==??", "=＝??"],
    ["repeated", "=?=?", "＝?＝?"],
    ["joined by a dropped control character", "a=\u0000?b", "a＝?b"],
    ["joined by a dropped line separator", "a=\u2028?b", "a＝?b"],
    ["joined by a dropped direction character", "a=\u202e?b", "a＝?b"],
    ["joined by half a surrogate pair", "a=\ud800?b", "a＝?b"],
    ["joined by several of them", "a=\r\n\u2066\udfff?b", "a＝?b"],
  ] as const) {
    it(`no "=?" is left in the name: ${what}`, () => {
      expect(fromWithSenderName(ADDRESS, title)).toBe(`"${name}" <${ADDRESS}>`);
    });
  }

  it("an = or a ? anywhere else stays as typed", () => {
    for (const title of ["a = b?", "Why? E=mc2", "?=", "= ?", "=\u200b?"]) {
      expect(fromWithSenderName(ADDRESS, title)).toBe(`"${title}" <${ADDRESS}>`);
    }
  });

  it("the plan's go-live title", () => {
    expect(fromWithSenderName(ADDRESS, 'Città, "S&A" <Test> 🙂')).toBe(`"Città, ＂S&A＂ ＜Test＞ 🙂" <${ADDRESS}>`);
  });

  it("every control character, line separator and direction character is left out", () => {
    for (const character of [...CONTROLS, ...DIRECTION]) {
      expect(fromWithSenderName(ADDRESS, `${character}Ac${character}me${character}`)).toBe(`Acme <${ADDRESS}>`);
    }
  });

  it("half a surrogate pair is left out, a whole emoji stays", () => {
    expect(fromWithSenderName(ADDRESS, "a\ud800b\udc00c")).toBe(`abc <${ADDRESS}>`);
    expect(fromWithSenderName(ADDRESS, "👩\u200d💻")).toBe(`"👩\u200d💻" <${ADDRESS}>`);
  });

  for (const [what, name] of [
    ["empty", ""],
    ["only spaces", "   "],
    ["only direction and control characters", `${DIRECTION.join("")}\r\n\t`],
  ] as const) {
    it(`an empty name (${what}) gives the address alone`, () => {
      expect(fromWithSenderName(ADDRESS, name)).toBe(ADDRESS);
    });
  }
});

describe("the address is the one of RESEND_FROM", () => {
  for (const [setting, address] of [
    [ADDRESS, ADDRESS],
    [`  ${ADDRESS}\n`, ADDRESS],
    [`Operai <${ADDRESS}>`, ADDRESS],
    [`"Operai, by <wellD>" <${ADDRESS}>`, ADDRESS],
    [`Operai < ${ADDRESS} > `, ADDRESS],
    [`<${ADDRESS}>`, ADDRESS],
    ["Operai <No-Reply+Desk@Operai.Example.Test>", "No-Reply+Desk@Operai.Example.Test"],
  ] as const) {
    it(JSON.stringify(setting), () => {
      expect(fromWithSenderName(setting, DEFAULT_TITLE)).toBe(`${DEFAULT_TITLE} <${address}>`);
    });
  }

  for (const setting of [
    "",
    "Operai",
    `Operai <${ADDRESS}`,
    `${ADDRESS}, other@evil.example`,
    `${ADDRESS} other@evil.example`,
    `Operai <${ADDRESS}, other@evil.example>`,
    `Operai <${ADDRESS}> (noreply)`,
    "Operai <a@b@c>",
    "Operai <no-reply@>",
    "Operai <@operai.example.test>",
    `Operai <"quoted"@operai.example.test>`,
    `Operai <${ADDRESS}\r\nBcc: other@evil.example>`,
    "Operai <>",
    // One `@` and no space, yet not one plain address: each of these characters alone is enough.
    ...[...",;:()[]\\\">"].map((c) => `Operai <no${c}reply@operai.example.test>`),
    ...[...",;:()[]\\\">"].map((c) => `no-reply@operai${c}example.test`),
  ]) {
    it(`not exactly one address: used unchanged, one log line that does not hold it (${JSON.stringify(setting)})`, () => {
      const lines: string[] = [];
      const spy = spyOn(console, "warn").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
      try {
        expect(fromWithSenderName(setting, "Evil <x@evil.example>")).toBe(setting);
      } finally {
        spy.mockRestore();
      }
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("RESEND_FROM");
      expect(lines[0]).not.toContain("@");
      expect(lines[0]).not.toContain("Operai <");
      expect(lines[0]).not.toContain("Evil");
    });
  }
});

/**
 * A reader of an address list (RFC 5322): splits at commas and semicolons that are outside quotes, comments and angle
 * brackets, and takes each entry's address from its angle brackets, else the entry. Independent of the code under test.
 */
const addressesOf = (from: string): string[] => {
  const entries: string[] = [""];
  let quoted = false;
  let angle = 0;
  let comment = 0;
  for (let i = 0; i < from.length; i++) {
    const ch = from[i]!;
    if (ch === "\\" && (quoted || comment > 0)) {
      entries[entries.length - 1] += ch + (from[++i] ?? "");
      continue;
    }
    if (ch === '"' && comment === 0) quoted = !quoted;
    else if (!quoted && ch === "(") comment++;
    else if (!quoted && ch === ")") comment--;
    else if (!quoted && comment === 0 && ch === "<") angle++;
    else if (!quoted && comment === 0 && ch === ">") angle--;
    else if (!quoted && comment === 0 && angle === 0 && (ch === "," || ch === ";")) {
      entries.push("");
      continue;
    }
    entries[entries.length - 1] += ch;
  }
  expect([quoted, angle, comment]).toEqual([false, 0, 0]);
  return entries.map((entry) => /<([^<>]*)>\s*$/.exec(entry)?.[1] ?? entry.trim());
};

describe("no title changes the address or adds a recipient or a header", () => {
  // Characters and fragments that end names, start addresses, split lists, fold headers or hide text.
  const PIECES = [
    ...CONTROLS,
    ...DIRECTION,
    ..." \"\\<>@,;:()[]=?.'`|%&/{}-_+#!*^~",
    ..."aZ09éß中",
    "🙂",
    "\u00a0",
    "\u3000",
    "\ufeff",
    "\u200b",
    "\u200d",
    "\ud800",
    "\udfff",
    "＂",
    "＼",
    "＜",
    "＞",
    "＠",
    "﹤",
    "﹫",
    "\r\nBcc: victim@evil.example",
    "\r\n\r\n<html>",
    '" <victim@evil.example>, "',
    "> , <victim@evil.example",
    '\\" <victim@evil.example>',
    "=?utf-8?q?=3Cvictim=40evil.example=3E?=",
    "=?",
    "%0d%0a",
    "victim@evil.example",
    "From: x",
  ];

  /** Seeded (xorshift32): a failure is the same failure on every run. */
  const randomTitles = (count: number): string[] => {
    let state = 0x2026_1223;
    const next = (below: number): number => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) % below;
    };
    return Array.from({ length: count }, () => Array.from({ length: 1 + next(24) }, () => PIECES[next(PIECES.length)]).join(""));
  };

  const SETTINGS = [ADDRESS, `Operai <${ADDRESS}>`, `"a@b, <c>" <${ADDRESS}>`];
  const HEAD = /^(?:[\p{L}\p{N} ]+|"[^"\\<>@\p{Cc}\u2028\u2029]*") $/u;

  /** What is wrong with `from`, or `undefined`. Collected, so 60 000 titles cost 60 000 checks and not 500 000 matchers. */
  const fault = (from: string): string | undefined => {
    if (from === ADDRESS) return undefined; // the name came out empty
    const tail = ` <${ADDRESS}>`;
    if (!from.endsWith(tail)) return "the address is not the setting's";
    if (!HEAD.test(from.slice(0, -tail.length) + " ")) return "the name is neither plain words nor one closed quoted string";
    for (const character of ["@", "<", ">"]) if (from.split(character).length !== 2) return `more than one ${character}`;
    if ([...CONTROLS, ...DIRECTION].some((c) => from.includes(c))) return "a control, separator or direction character";
    if (!from.isWellFormed()) return "half a surrogate pair";
    if (from.slice(0, -tail.length).includes("=?")) return "the start of an encoded word in the name";
    return undefined;
  };

  it("holds for 60 000 hostile titles, against every shape of the setting", () => {
    const broken: unknown[] = [];
    let quoted = 0;
    for (const [index, title] of randomTitles(60_000).entries()) {
      const from = fromWithSenderName(SETTINGS[index % SETTINGS.length]!, title);
      const wrong = fault(from);
      if (wrong !== undefined) broken.push({ title, from, wrong });
      if (from.startsWith('"')) quoted++;
    }
    expect(broken.slice(0, 3)).toEqual([]);
    expect(quoted).toBeGreaterThan(30_000); // the corpus really reaches the quoted form
  });

  it("and an address-list reader finds one address, the setting's", () => {
    for (const title of [...randomTitles(5_000), ...PIECES, PIECES.join("")]) {
      expect(addressesOf(fromWithSenderName(ADDRESS, title))).toEqual([ADDRESS]);
    }
  });

  it("the reader itself sees the second address of an unprotected name (control)", () => {
    expect(addressesOf(`x <victim@evil.example>, y <${ADDRESS}>`)).toEqual(["victim@evil.example", ADDRESS]);
  });
});

/**
 * The title rule (specs/20261221-service-desk-portal T29; AC-10.3, AC-10.4; plan § The title rule). One function for the
 * deployment's default and a desk's own title.
 */
import { describe, expect, it } from "bun:test";
import { BUILT_IN_TITLE, TITLE_MAX, parseDeskTitle } from "./deskTitle";

const accepted = (title: string | null) => ({ ok: true as const, title });
const character = { ok: false as const, reason: "character" as const };
const tooLong = { ok: false as const, reason: "too_long" as const };

describe("the constants", () => {
  it("the built-in title is spelled as the spec spells it (AC-10.1), and 60 is the limit (AC-10.4)", () => {
    expect(BUILT_IN_TITLE).toBe("Service desk WellD");
    expect(TITLE_MAX).toBe(60);
  });
});

describe("outer spaces and none (AC-10.3)", () => {
  it("removes the spaces at the start and end, keeping inner spaces, case and accents", () => {
    expect(parseDeskTitle("  Aiuto  Città  SA  ")).toEqual(accepted("Aiuto  Città  SA"));
  });

  it.each(["", " ", "     ", " \u00a0\u3000 "])("is none for %j", (raw) => {
    expect(parseDeskTitle(raw)).toEqual(accepted(null));
  });

  it("removes the spaces before it counts: 60 characters between spaces are accepted", () => {
    const sixty = "a".repeat(60);
    expect(parseDeskTitle(`   ${sixty}   `)).toEqual(accepted(sixty));
  });
});

// D52, the cases of "nothing to see". The same list, character for character, in projects-api/src/desk/deskTitle.test.ts and
// projects-ui/src/lib/desk.test.ts: the server and the dialog must give the same result. Change both together.
const UNSEEN = [
  "\u200B", // zero-width space
  "\u200C", // zero-width non-joiner
  "\u200D", // zero-width joiner
  "\u2060", // word joiner
  "\u00AD", // soft hyphen
  "\u034F", // combining grapheme joiner
  "\u061C", // Arabic letter mark
  "\u200E", // left-to-right mark
  "\u200F", // right-to-left mark
  "\u202A", // embedding
  "\u202B", // embedding
  "\u202C", // pop
  "\u202D", // override
  "\u202E", // override
  "\u2066", // isolate
  "\u2067", // isolate
  "\u2068", // isolate
  "\u2069", // pop isolate
  "\u115F", // Hangul filler
  "\u1160", // Hangul filler
  "\u3164", // Hangul filler
  "\uFFA0", // Hangul filler
  "\u2800", // blank Braille cell
  "\u180E", // Mongolian vowel separator
  "\uFE0F", // variation selector
  "\u{E0041}", // tag character
  "\uFFF9", // annotation anchor: a format character, not default-ignorable
];
const NOTHING_TO_SEE = [
  ...UNSEEN,
  UNSEEN.join(""),
  "\u200B\u200E\u00AD",
  "  \u200B  \u2800 \u3164  ",
  "\u200B \u200B",
  "\uFEFF",
  "\u200B".repeat(61),
  "\u2800 ".repeat(61),
  "\u{E0041}".repeat(200),
];
/** One visible character beside invisible ones: a title, kept as typed. */
const SEEN_TITLES = [
  ...UNSEEN.flatMap((c) => [`a${c}`, `${c}a`, `${c}a${c}`]),
  "a",
  ".",
  "\u{1F642}", // an emoji alone
  "\u{1F469}\u200D\u{1F4BB}", // a joined emoji
  "\u2764\uFE0F", // an emoji with a variation selector
  "\u2801", // a Braille cell with a dot
  "a\u200B \u200Bb",
];

describe("nothing to see is none (AC-10.1, AC-10.3, D52)", () => {
  it("is none for each invisible character, alone, together, between spaces and more than 60 of them", () => {
    for (const raw of NOTHING_TO_SEE) {
      expect({ raw, result: parseDeskTitle(raw) }).toEqual({ raw, result: accepted(null) });
    }
  });

  it("keeps as typed a title with one visible character, invisible ones included", () => {
    for (const raw of SEEN_TITLES) {
      expect({ raw, result: parseDeskTitle(raw) }).toEqual({ raw, result: accepted(raw) });
    }
  });

  it("counts the invisible characters of a title that can be seen", () => {
    expect(parseDeskTitle(`a${"\u200B".repeat(59)}`)).toEqual(accepted(`a${"\u200B".repeat(59)}`));
    expect(parseDeskTitle(`a${"\u200B".repeat(60)}`)).toEqual(tooLong);
  });
});

describe("the count (AC-10.4)", () => {
  it("accepts 60 and refuses 61, never cutting", () => {
    expect(parseDeskTitle("a".repeat(60))).toEqual(accepted("a".repeat(60)));
    expect(parseDeskTitle("a".repeat(61))).toEqual(tooLong);
  });

  it("counts code points, not UTF-16 units: 60 emoji are accepted, 61 refused", () => {
    expect(parseDeskTitle("🙂".repeat(60))).toEqual(accepted("🙂".repeat(60)));
    expect(parseDeskTitle("🙂".repeat(61))).toEqual(tooLong);
  });

  it("does not normalise: a letter and a combining accent count as two and stay two", () => {
    const decomposed = "a\u0300".repeat(30);
    expect(parseDeskTitle(decomposed)).toEqual(accepted(decomposed));
    expect(parseDeskTitle(`${decomposed}a`)).toEqual(tooLong);
  });
});

describe("refused characters (AC-10.4)", () => {
  // Every Unicode control character (Cc), the two Unicode line and paragraph separators, and half a surrogate pair.
  const controls = [
    ...Array.from({ length: 0x20 }, (_, i) => i),
    ...Array.from({ length: 0xa0 - 0x7f }, (_, i) => 0x7f + i),
    0x2028,
    0x2029,
  ];
  const refused = [...controls.map((code) => String.fromCharCode(code)), "\ud800", "\udfff"];

  it("refuses each of them at the start, in the middle and at the end, before any trimming", () => {
    for (const bad of refused) {
      for (const raw of [`${bad}Acme`, `Ac${bad}me`, `Acme${bad}`, bad, ` ${bad} `]) {
        expect({ raw, result: parseDeskTitle(raw) }).toEqual({ raw, result: character });
      }
    }
  });

  it("says `character` for a long title that also holds one", () => {
    expect(parseDeskTitle(`${"a".repeat(80)}\n`)).toEqual(character);
  });
});

describe("any other character is accepted as written (AC-10.4)", () => {
  it.each([
    "<b>x</b> https://x.test",
    'Città, "S&A" <Test> 🙂',
    "👩‍💻 Help",
    "Acme \u202eevil\u202c",
    "a\u00a0b",
  ])("keeps %j", (raw) => {
    expect(parseDeskTitle(raw)).toEqual(accepted(raw));
  });
});

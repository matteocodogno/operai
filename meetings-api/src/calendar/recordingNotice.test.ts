import { describe as suite, expect, it } from "bun:test";
import {
  RECORDING_NOTICE_EN,
  RECORDING_NOTICE_IT,
  describe as describeEvent,
  meetingLink,
  recordingNotice,
} from "./recordingNotice";

// AC-3.1 notice then link; AC-3.2 the owner's O1 wording, byte for byte; AC-3.3 nothing else.

const URL_BASE = "https://operai.welld.io";
const ID = "8f6c1d52-3b0e-4a39-9d52-0a7d6a1c2e11";

suite("recording notice (O1)", () => {
  it("equals the spec's O1 strings byte for byte", () => {
    expect(RECORDING_NOTICE_IT).toBe("Questo incontro potrà essere registrato e trascritto da WellD per la presa di note.");
    expect(RECORDING_NOTICE_EN).toBe("This meeting may be recorded and transcribed by WellD for note-taking.");
    // the Italian "à" is the single precomposed code point U+00E0, not "a" + U+0300
    expect(RECORDING_NOTICE_IT.includes("à")).toBe(true);
    expect(RECORDING_NOTICE_IT.normalize("NFC")).toBe(RECORDING_NOTICE_IT);
    expect(Buffer.from(RECORDING_NOTICE_EN, "utf8").toString("hex")).toBe(
      Buffer.from("This meeting may be recorded and transcribed by WellD for note-taking.", "ascii").toString("hex"),
    );
  });

  it("exposes one constant per language, with no stray whitespace", () => {
    expect(recordingNotice.it).toBe(RECORDING_NOTICE_IT);
    expect(recordingNotice.en).toBe(RECORDING_NOTICE_EN);
    for (const text of Object.values(recordingNotice)) expect(text).toBe(text.trim());
    expect(Object.keys(recordingNotice).sort()).toEqual(["en", "it"]);
  });
});

suite("describe({ language, meetingId })", () => {
  for (const language of ["it", "en"] as const) {
    it(`is exactly notice + blank line + link (${language})`, () => {
      expect(describeEvent({ language, meetingId: ID, suitePublicUrl: URL_BASE })).toBe(
        `${recordingNotice[language]}\n\n${URL_BASE}/my-meetings/m/${ID}`,
      );
    });
  }

  it("starts with the notice and has exactly two lines of text around one blank line", () => {
    const out = describeEvent({ language: "en", meetingId: ID, suitePublicUrl: URL_BASE });
    expect(out.startsWith(RECORDING_NOTICE_EN)).toBe(true);
    expect(out.split("\n")).toEqual([RECORDING_NOTICE_EN, "", `${URL_BASE}/my-meetings/m/${ID}`]);
  });

  it("tolerates a trailing slash on the base URL and encodes the id", () => {
    expect(meetingLink(ID, `${URL_BASE}//`)).toBe(`${URL_BASE}/my-meetings/m/${ID}`);
    expect(meetingLink("a/b c", URL_BASE)).toBe(`${URL_BASE}/my-meetings/m/a%2Fb%20c`);
  });

  it("reads SUITE_PUBLIC_URL, falling back to the production default", () => {
    const previous = process.env.SUITE_PUBLIC_URL;
    try {
      process.env.SUITE_PUBLIC_URL = "https://suite.example.test/";
      expect(meetingLink(ID)).toBe(`https://suite.example.test/my-meetings/m/${ID}`);
      delete process.env.SUITE_PUBLIC_URL;
      expect(meetingLink(ID)).toBe(`${URL_BASE}/my-meetings/m/${ID}`);
    } finally {
      if (previous === undefined) delete process.env.SUITE_PUBLIC_URL;
      else process.env.SUITE_PUBLIC_URL = previous;
    }
  });

  it("never carries host title, deal value, agenda or notes (AC-3.3)", () => {
    // What a meeting row holds. describe() has no parameter for any of it; the extra
    // fields are passed to prove that even a caller that spreads a meeting in leaks nothing.
    const meeting = {
      id: ID,
      title: "Acme renewal — Q4 pricing",
      hostTitle: "Acme SA — Rinnovo 2027",
      dealValue: "CHF 480'000",
      agenda: "1. Sconto volume 2. Penali SLA",
      notes: "Il cliente minaccia di andare via",
      language: "it" as const,
    };
    for (const language of ["it", "en"] as const) {
      const out = describeEvent({ ...meeting, language, meetingId: meeting.id, suitePublicUrl: URL_BASE } as never);
      expect(out).toBe(`${recordingNotice[language]}\n\n${URL_BASE}/my-meetings/m/${ID}`);
      for (const secret of [meeting.title, meeting.hostTitle, meeting.dealValue, meeting.agenda, meeting.notes, "Acme", "480"]) {
        expect(out.includes(secret)).toBe(false);
      }
    }
  });
});

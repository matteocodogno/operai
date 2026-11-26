import { describe, expect, it } from "bun:test";
import {
  clip,
  MAX_BODY,
  MAX_TITLE,
  NOTIFICATION_KINDS,
  catalog,
  renderNotification,
  type NotificationKind,
} from "./notificationCopy";

// AC-12.5: every notification exists in English and Italian. AC-12.1/12.2: the
// text carries the title and the outcome, and the participant notice says AI.

describe("catalog parity", () => {
  it("has the same kinds in both languages, and every kind is in the exported list", () => {
    expect(Object.keys(catalog.en).sort()).toEqual([...NOTIFICATION_KINDS].sort());
    expect(Object.keys(catalog.it).sort()).toEqual([...NOTIFICATION_KINDS].sort());
  });

  it("has non-empty title and body in both languages for every kind", () => {
    for (const lang of ["en", "it"] as const) {
      for (const kind of NOTIFICATION_KINDS) {
        const copy = catalog[lang][kind];
        expect(copy.title("Budget review").trim().length).toBeGreaterThan(0);
        expect(copy.body("Budget review").trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("Italian is actually Italian: no kind reuses the English text", () => {
    for (const kind of NOTIFICATION_KINDS) {
      expect(catalog.it[kind].title("X")).not.toBe(catalog.en[kind].title("X"));
      expect(catalog.it[kind].body("X")).not.toBe(catalog.en[kind].body("X"));
    }
  });
});

describe("renderNotification", () => {
  it("returns English as the default text and Italian as the variant", () => {
    const n = renderNotification("transcription_done", "Budget review");
    expect(n.title).toContain("Budget review");
    expect(n.it.title).toContain("Budget review");
    expect(n.title).not.toBe(n.it.title);
    expect(n.severity).toBe("success");
  });

  it("carries the meeting title and the outcome for each kind (AC-12.2)", () => {
    const outcome: Record<NotificationKind, "success" | "warning" | "info"> = {
      participant_added: "info",
      transcription_done: "success",
      transcription_failed: "warning",
      upload_refused: "warning",
      summary_done: "success",
      summary_failed: "warning",
      meeting_starting: "info",
      meeting_not_recorded: "warning",
    };
    for (const kind of NOTIFICATION_KINDS) {
      const n = renderNotification(kind, "Acme renewal");
      expect(n.title).toContain("Acme renewal");
      expect(n.it.title).toContain("Acme renewal");
      expect(n.severity).toBe(outcome[kind]);
    }
  });

  it("the participant notice states that the meeting was recorded or transcribed with AI (AC-12.1), in both languages", () => {
    const n = renderNotification("participant_added", "Acme renewal");
    expect(n.body).toMatch(/AI/);
    expect(n.it.body).toMatch(/IA/);
  });

  it("keeps title and body inside notify-api's limits however long the meeting title is", () => {
    expect(MAX_TITLE).toBe(200);
    expect(MAX_BODY).toBe(2000);
    for (const kind of NOTIFICATION_KINDS) {
      const n = renderNotification(kind, "T".repeat(5000));
      expect(n.title.length).toBeLessThanOrEqual(MAX_TITLE);
      expect(n.it.title.length).toBeLessThanOrEqual(MAX_TITLE);
      expect(n.body.length).toBeLessThanOrEqual(MAX_BODY);
      expect(n.it.body.length).toBeLessThanOrEqual(MAX_BODY);
    }
  });

  it("never puts transcript, summary or answer text anywhere: only the title it was given", () => {
    const n = renderNotification("summary_done", "CANARY-TITLE");
    const everything = JSON.stringify(n);
    expect(everything.replaceAll("CANARY-TITLE", "")).not.toMatch(/CANARY/);
  });
});

// specs/20261126-meeting-scheduling T14, design S8, AC-9.1 to AC-9.4.
describe("reminder copy (design S8)", () => {
  it("has both reminder kinds in the list and in both languages (the parity test above covers the rest)", () => {
    expect(NOTIFICATION_KINDS).toContain("meeting_starting");
    expect(NOTIFICATION_KINDS).toContain("meeting_not_recorded");
  });

  it("renders the design's text exactly, EN and IT, with severity", () => {
    const starting = renderNotification("meeting_starting", "Acme renewal");
    expect(starting).toEqual({
      severity: "info",
      title: "Acme renewal starts now — start the recording",
      body: "Open the meeting to start recording.",
      it: { title: "Acme renewal inizia ora — avvia la registrazione", body: "Apri la riunione per avviare la registrazione." },
    });
    const missed = renderNotification("meeting_not_recorded", "Acme renewal");
    expect(missed).toEqual({
      severity: "warning",
      title: "Acme renewal was not recorded — upload a file or type the notes",
      body: "Nothing was captured. Open the meeting to upload a file or type the notes.",
      it: {
        title: "Acme renewal non è stata registrata — carica un file o scrivi gli appunti",
        body: "Non è stato acquisito nulla. Apri la riunione per caricare un file o scrivere gli appunti.",
      },
    });
  });

  it("a 200-character title is clipped and the call to action stays whole, in both languages (AC-9.4)", () => {
    const long = "T".repeat(200);
    const tails = {
      meeting_starting: [" starts now — start the recording", " inizia ora — avvia la registrazione"],
      meeting_not_recorded: [" was not recorded — upload a file or type the notes", " non è stata registrata — carica un file o scrivi gli appunti"],
    } as const;
    for (const kind of ["meeting_starting", "meeting_not_recorded"] as const) {
      const n = renderNotification(kind, long);
      expect(n.title.endsWith(tails[kind][0])).toBe(true);
      expect(n.it.title.endsWith(tails[kind][1])).toBe(true);
      expect(n.title.length).toBeLessThanOrEqual(MAX_TITLE);
      expect(n.it.title.length).toBeLessThanOrEqual(MAX_TITLE);
      // the title lost its own tail, marked with an ellipsis, not the sentence
      expect(n.title).toContain("T…");
      expect(n.it.title).toContain("T…");
    }
  });

  it("a title already inside the limit is not touched, at the boundary", () => {
    // 120 is the longest title inserted into a sentence
    const n = renderNotification("meeting_starting", "A".repeat(120));
    expect(n.title).toBe(`${"A".repeat(120)} starts now — start the recording`);
    const over = renderNotification("meeting_starting", "A".repeat(121));
    expect(over.title).toBe(`${"A".repeat(119)}… starts now — start the recording`);
  });

  it("never clips inside an emoji", () => {
    const n = renderNotification("meeting_starting", "😀".repeat(200));
    expect(n.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(n.title.endsWith(" starts now — start the recording")).toBe(true);
    expect(clip("😀😀", 2)).toBe("…");
  });

  it("the bodies carry nothing of the meeting: no title, in either language (AC-9.4)", () => {
    for (const kind of ["meeting_starting", "meeting_not_recorded"] as const) {
      const n = renderNotification(kind, "CANARY-TITLE");
      expect(n.body).not.toContain("CANARY");
      expect(n.it.body).not.toContain("CANARY");
      expect(n.title).toContain("CANARY-TITLE");
      // the same body whatever the meeting is called
      expect(renderNotification(kind, "Other").body).toBe(n.body);
      expect(renderNotification(kind, "Other").it.body).toBe(n.it.body);
    }
  });
});

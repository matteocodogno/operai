/**
 * What wellD shows for a desk's guest, and the state activities-api is told (specs/20261221-service-desk AC-2.7, AC-2.9, AC-6.3;
 * plan.md § resolve `related`). Pure: no database.
 */
import { describe, expect, it } from "bun:test";
import { guestAnswer } from "./ownerLabel";

const entry = { name: "Ada Client" as string | null, email: "ada@client.test" as string | null, erased: false, removed: false, deskActive: true };

describe("guestAnswer", () => {
  it("a current entry on an active desk is `listed`, labelled with the entry's name (AC-2.9)", () => {
    expect(guestAnswer(entry)).toEqual({ label: "Ada Client", guest: { state: "listed", name: "Ada Client", email: "ada@client.test" } });
  });

  it("labels with the email address when the entry has no name (AC-2.9)", () => {
    expect(guestAnswer({ ...entry, name: null })).toEqual({
      label: "ada@client.test",
      guest: { state: "listed", name: null, email: "ada@client.test" },
    });
  });

  it("a removed entry is `removed`, keeping its label (AC-2.7)", () => {
    expect(guestAnswer({ ...entry, removed: true })).toEqual({
      label: "Ada Client",
      guest: { state: "removed", name: "Ada Client", email: "ada@client.test" },
    });
  });

  it("an inactive desk makes a current entry `removed` (AC-1.8)", () => {
    expect(guestAnswer({ ...entry, deskActive: false }).guest.state).toBe("removed");
  });

  it("an erased guest is `erased` with an empty label and no name or email, whatever else holds", () => {
    for (const over of [{}, { removed: true }, { deskActive: false }]) {
      expect(guestAnswer({ ...entry, ...over, name: null, email: null, erased: true })).toEqual({
        label: "",
        guest: { state: "erased", name: null, email: null },
      });
    }
    // Even if a stale name were still present, an erased guest never shows it.
    expect(guestAnswer({ ...entry, erased: true }).guest).toEqual({ state: "erased", name: null, email: null });
  });

  it("a guest with neither name nor email that is not erased is labelled empty rather than invented", () => {
    expect(guestAnswer({ ...entry, name: null, email: null }).label).toBe("");
  });
});

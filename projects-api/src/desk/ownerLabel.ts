/**
 * What wellD shows for a guest of a project's desk, and the state activities-api is told (specs/20261221-service-desk AC-1.8, AC-2.7,
 * AC-2.9, AC-6.3; plan.md § resolve `related`; ADR 20261221-a-guests-identity-lives-only-in-projects-api-…). Pure.
 *
 *   listed   a current entry on the project's ACTIVE desk
 *   removed  the entry was removed, or the desk is inactive (the tickets the guest owns stay, AC-2.7); the label is kept
 *   erased   the guest was erased: `label: ""`, name and email null, whatever the entry or the desk is
 *
 * The label is the entry's name on THAT project's desk, else the guest's address (AC-2.9). An erased guest has neither, so nothing of
 * the guest is ever read once `erased` is set. The name and address are personal data: callers never log them.
 */

export type GuestState = "listed" | "removed" | "erased";

export interface GuestFacts {
  /** The entry's own name on this desk (null when absent or erased). */
  readonly name: string | null;
  /** The guest's address (null once erased). */
  readonly email: string | null;
  readonly erased: boolean;
  /** The entry has a `removedAt`. */
  readonly removed: boolean;
  readonly deskActive: boolean;
}

export interface GuestAnswer {
  readonly label: string;
  readonly guest: { readonly state: GuestState; readonly name: string | null; readonly email: string | null };
}

export function guestAnswer(facts: GuestFacts): GuestAnswer {
  if (facts.erased) return { label: "", guest: { state: "erased", name: null, email: null } };
  const state: GuestState = facts.removed || !facts.deskActive ? "removed" : "listed";
  return { label: facts.name ?? facts.email ?? "", guest: { state, name: facts.name, email: facts.email } };
}

// ─── What the portal shows (specs/20261221-service-desk-portal AC-4.3, R-A1) ──

/** An owner to another guest of the desk. `former` states that the guest was erased; `unknown` that no entry was found. */
export type PortalOwner =
  | { readonly kind: "guest"; readonly name: string | null; readonly email: string }
  | { readonly kind: "former" }
  | { readonly kind: "unknown" };

/** The owner's entry on the ticket's own desk, removed or not. */
export interface OwnerEntry {
  readonly name: string | null;
  readonly guest: { readonly email: string | null; readonly erasedAt: Date | null };
}

export function portalOwner(entry: OwnerEntry | undefined): PortalOwner {
  if (!entry) return { kind: "unknown" };
  if (entry.guest.erasedAt !== null) return { kind: "former" };
  const { email } = entry.guest;
  return email === null ? { kind: "unknown" } : { kind: "guest", name: entry.name, email };
}

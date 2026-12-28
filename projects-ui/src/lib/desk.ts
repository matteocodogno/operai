/**
 * What the Desk card works out of a desk and its list (specs/20261221-service-desk AC-1.6, AC-2.1, AC-2.9, D33). Pure: the
 * components draw the answers. A guest's address and name are personal data; nothing here logs them.
 */
import type { DeskEntry, DeskView } from './deskApi'
import { maxLength } from './validate'

/** The longest name the server takes (design S5). */
const NAME_MAX = 120

export const hasName = (entry: DeskEntry): boolean => Boolean(entry.name?.trim())

/** An entry is shown by its name, else its email address (AC-2.9). */
export const entryLabel = (entry: DeskEntry): string => (entry.name?.trim() ? entry.name : entry.email)

/** The list is kept in label order, as the server sends it; an added entry takes its place without a read. */
const byLabel = (a: DeskEntry, b: DeskEntry): number =>
  entryLabel(a).localeCompare(entryLabel(b), undefined, { sensitivity: 'base' })

/** A syntactic check only: the server decides which addresses, and which domains, it takes. */
export const looksLikeEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())

export const nameFits = (value: string): boolean => maxLength(value, NAME_MAX) === null

/**
 * The desk after a guest write that answered `version` (D33). `missedWrite`: the version moved by more than this write, so a
 * colleague changed the desk after the card read it. The card then keeps the version it really saw, so its next change is
 * refused as stale instead of overwriting theirs, and the caller reads the desk again.
 */
function afterGuestWrite(
  desk: DeskView,
  guests: DeskEntry[],
  version: number,
): { desk: DeskView; missedWrite: boolean } {
  const missedWrite = version !== desk.version + 1
  return { desk: { ...desk, guests, version: missedWrite ? desk.version : version }, missedWrite }
}

export const withGuestAdded = (desk: DeskView, entry: DeskEntry, version: number) =>
  afterGuestWrite(
    desk,
    [...desk.guests.filter((other) => other.guestId !== entry.guestId), entry].sort(byLabel),
    version,
  )

export const withGuestRemoved = (desk: DeskView, guestId: string, version: number) =>
  afterGuestWrite(
    desk,
    desk.guests.filter((entry) => entry.guestId !== guestId),
    version,
  )

/**
 * The desk a write answered, for the card that held `previous`. A deactivation reads no team, so for an attached team's member
 * its answer says `onProject: null`, "not looked at". That is not a failed read: what the card already knew of the same
 * default assignee stands (AC-1.6).
 */
export function afterDeskWrite(previous: DeskView | null, next: DeskView): DeskView {
  const known = previous?.defaultAssignee
  if (next.defaultAssignee.onProject !== null || known === undefined || known.id !== next.defaultAssignee.id)
    return next
  return { ...next, defaultAssignee: { ...next.defaultAssignee, onProject: known.onProject } }
}

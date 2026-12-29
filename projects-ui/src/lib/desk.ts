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

/** The most a desk's title may hold, counted in Unicode code points: an emoji is one (AC-10.4). */
export const TITLE_MAX = 60

/** Every control character, U+2028, U+2029 and half a surrogate pair. Tested on the raw value, before trimming. */
const TITLE_REFUSED = /[\p{Cc}\p{Cs}\u2028\u2029]/u

/**
 * At least one character that can be seen (D52): anything but default-ignorable and format characters, spaces and the blank
 * Braille cell. The same pattern as projects-api's, tested on the same cases.
 */
const TITLE_SEEN = /[^\p{Default_Ignorable_Code_Point}\p{Cf}\p{White_Space}\u2800]/u

export type ParsedDeskTitle =
  | { ok: true; title: string | null }
  | { ok: false; reason: 'character' }
  | { ok: false; reason: 'too_long'; count: number }

/**
 * The title rule of projects-api (`src/desk/deskTitle.ts`, specs/20261221-service-desk-portal § The title rule), so that the
 * dialog refuses exactly what the server refuses: a refused character anywhere, then `trim()`, then a title in which nothing
 * can be seen, the empty one included, is "no title of its own" (`null`), then the count. Nothing is cut, replaced or
 * normalised; the server stays the authority.
 */
export function parseDeskTitle(raw: string): ParsedDeskTitle {
  if (TITLE_REFUSED.test(raw)) return { ok: false, reason: 'character' }
  const title = raw.trim()
  if (!TITLE_SEEN.test(title)) return { ok: true, title: null }
  const count = [...title].length
  return count > TITLE_MAX ? { ok: false, reason: 'too_long', count } : { ok: true, title }
}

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

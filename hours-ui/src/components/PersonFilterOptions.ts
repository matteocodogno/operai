/**
 * The Person filter's options (specs/20261112-time-tracking T29; AC-4.8, AC-5.5; design S4 "Filters card"). Pure. A person is
 * named by `personName` (`lib/personName`), the one rule shared by the three places that list a person — the Person filter, the
 * Person column of the entries and the person totals — so one account is never named two ways.
 */
import type { TotalsAnswer } from '../lib/hoursApi.types'
import { personName } from '../lib/personName'

/** One choice of the Person filter: `id` is the user id the filter then sends as `userId`. */
export type PersonOption = { id: string; label: string }

/**
 * The options of the Person filter: the `person` groups of the totals, as the server sent them (complete,
 * never paged, by name). Only keyed groups are people; a merged group is not offered.
 */
export const personOptions = (answer: TotalsAnswer): PersonOption[] =>
  answer.groups.flatMap((group) =>
    group.kind === 'keyed' ? [{ id: group.key, label: personName(group.label, group.status ?? 'unknown') }] : [],
  )

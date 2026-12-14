/**
 * How a person is named (specs/20261112-time-tracking T29; AC-4.8, AC-5.5; design S4 "Filters card"). Pure, and shared by every
 * place that lists a person — the Person filter, the Person column of the entries, the person totals and the "By person" table of
 * `./HostHours` (specs/20261112-project-hours T13) — so one account is never named two ways. It imports no component and no React:
 * `./HostHours` renders in a host's tree and loads only what it is made of (`HostHours.graph.test.ts`).
 *
 * The name is whatever `auth` resolved at the time of the read (ADR 20260807-live-identity-resolution-by-id-fail-soft), so a person
 * renamed since shows under the new name everywhere at once; nothing here stores or caches one. `auth` keeps no name for a
 * deactivated account and answers none for one it cannot resolve: both are words from the catalog, and the deactivated one says
 * so, because its hours are still counted.
 */
import { strings } from '../strings'
import type { Person } from './hoursApi.types'

/** A person as the screen names them: the resolved name, else "Unknown user"; "(deactivated)" for a closed account. */
export const personName = (name: string | null, status: Person['status']): string => {
  const known = name !== null && name.trim() !== '' ? name : strings.everyone.person.unknown
  return status === 'deleted' ? strings.everyone.person.deactivated(known) : known
}

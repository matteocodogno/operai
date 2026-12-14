/**
 * hostFilter — the Project and Deal filters of a view of hours, the two whose figures depend on Meetings saying which meetings are
 * linked to the record (specs/20261112-time-tracking AC-4.11, D45; specs/20261112-project-hours AC-4.8; design S4). Pure, and shared
 * by My hours and Everyone's hours, so both pages decide the one refusal state, and which filter it names, the same way. The state
 * that holds the two picks, and "Clear the … filter", is `useHostFilter`.
 */
import { isCode } from './errors'
import type { DealChoice, ProjectChoice } from './searchers'
import type { HoursQueryState } from './useHoursQuery'

/** The host filter a refusal is about: the meetings linked to a deal, or to a project (specs/20261112-project-hours AC-4.8). */
export type HostFilterKind = 'deal' | 'project'

/**
 * The host filter that is set, if any. Both depend on the one Meetings answer, so with both set the project's words show — the
 * person is never told about a filter that is not set — and clearing it leaves the deal's refusal if the deal still triggers it.
 */
export const hostFilterOf = ({
  project,
  deal,
}: {
  project: ProjectChoice | null
  deal: DealChoice | null
}): HostFilterKind | null => (project !== null ? 'project' : deal !== null ? 'deal' : null)

/**
 * Meetings cannot say which meetings belong to the filtered deal (AC-4.11) or project (specs/20261112-project-hours AC-4.8): the
 * refusal (503 `host_unavailable`) that turns into one state.
 */
export const refusedMeetingsRead = (state: HoursQueryState<unknown>): boolean =>
  state.status === 'error' && isCode(state.error, 'host_unavailable')

/**
 * The filter that blocks the whole view, or `null`: the host filter that is set, when the view's reads (or its export's walk) met
 * the refusal. Totals and Entries are then replaced by one banner that names it, and nothing is drawn until the link can be read.
 */
export const blockingFilter = (filter: HostFilterKind | null, refused: boolean): HostFilterKind | null =>
  filter !== null && refused ? filter : null

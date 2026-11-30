/**
 * bannerNotes — what a view of hours tells `HoursBanners` about the names it could not load or may not show
 * (specs/20261112-time-tracking T25; AC-4.7, AC-4.10; specs/20261112-project-hours AC-4.10). Pure, and shared by My hours and
 * Everyone's hours, which keep the last settled notes while the next answers load (`sameBanners`) and show none while a banner
 * stands in place of the view (`NO_BANNERS`).
 */
import type { HostFilterKind } from './hostFilter'
import type { GroupBy, TotalsAnswer, UnavailableSource } from './hoursApi.types'

export type BannerNotes = {
  /** The sources a read could not ask (`unavailableSources` of every answer on screen), in the catalog's order. */
  sources: UnavailableSource[]
  /**
   * The grouping whose meeting link did not answer, so the meeting hours are one separate row: by deal while the meeting → deal
   * link did not, by project while the meeting → project link did not. A view groups by one thing, so at most one.
   */
  groupingUnavailable: HostFilterKind | null
  /** Anything on screen is withheld because the viewer may not read it (`hasHiddenName`). */
  hiddenNames: boolean
}

/** No note at all. */
export const NO_BANNERS: BannerNotes = { sources: [], groupingUnavailable: null, hiddenNames: false }

/** Whether two sets of notes say the same, so the page keeps the one it shows. */
export const sameBanners = (a: BannerNotes, b: BannerNotes): boolean =>
  a.sources.join() === b.sources.join() &&
  a.groupingUnavailable === b.groupingUnavailable &&
  a.hiddenNames === b.hiddenNames

/** `groupingUnavailable` of a view grouped by `group`, from its totals: whether they say the link of that grouping did not answer. */
export const groupingUnavailableOf = (group: GroupBy, totals: TotalsAnswer | null): HostFilterKind | null => {
  if (group === 'deal' && (totals?.unavailable.includes('meeting-deals') ?? false)) return 'deal'
  if (group === 'project' && (totals?.unavailable.includes('meeting-projects') ?? false)) return 'project'
  return null
}

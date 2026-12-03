import { useState } from 'react'
import { hostFilterOf } from './hostFilter'
import type { HostFilterKind } from './hostFilter'
import type { DealChoice, ProjectChoice } from './searchers'

/**
 * The picked project and deal of a view of hours, and "Clear the … filter" (specs/20261112-time-tracking T25, T29;
 * specs/20261112-project-hours T12, AC-4.8), shared by My hours and Everyone's hours. The picks live in memory, not in the
 * address, because a pick needs its label and the URL carries none (so a host filter is never present on a first load).
 */
export const useHostFilter = () => {
  const [project, setProject] = useState<ProjectChoice | null>(null)
  const [deal, setDeal] = useState<DealChoice | null>(null)

  /** "Clear the … filter" of the refusal: drops the filter the banner names and puts focus in its picker. */
  const clearHostFilter = (kind: HostFilterKind) => {
    if (kind === 'project') {
      setProject(null)
      document.querySelector<HTMLElement>('[data-testid="hours-filter-project-input"]')?.focus()
      return
    }
    setDeal(null)
    document.querySelector<HTMLElement>('[data-testid="hours-filter-deal-input"]')?.focus()
  }

  return { project, setProject, deal, setDeal, hostFilter: hostFilterOf({ project, deal }), clearHostFilter }
}

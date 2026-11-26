import { useCallback, useState } from 'react'
import { useResource } from '../../hooks/useResource'
import { codeOf, statusOf } from '../../lib/errors'
import { describeHost, hostNames, useHosts } from '../../lib/hostLinks'
import { getHost } from '../../lib/meetingsApi'
import type { HostRef } from '../../lib/types'

export type HostProblem = 'forbidden' | 'notFound' | 'unavailable'

/** The codes a host that is not there answers with, at lookup or at create. */
export const HOST_NOT_FOUND_CODES = new Set(['host_entity_not_found', 'host_not_registered'])

/** Sorts a failed host lookup (or create) into what the page shows; AC-1.5 and AC-1.6 read the same. */
export const hostProblemOf = (error: unknown): HostProblem => {
  if (statusOf(error) === 403) return 'forbidden'
  const code = codeOf(error)
  if (statusOf(error) === 404 || (code !== null && HOST_NOT_FOUND_CODES.has(code))) return 'notFound'
  return 'unavailable'
}

/**
 * Looks the host record up as the caller and sorts the outcome into the problem a form shows (or none).
 * `markGone` is for a create that answered "the host is not there"; `clearGone` forgets it.
 * No host reference: nothing is fetched and there is never a problem.
 */
export function useHostLookup(hostRef: HostRef | null) {
  const hosts = useHosts()
  const { app: hostApp, entityType: hostType, entityId: hostId } = hostRef ?? { app: '', entityType: '', entityId: '' }
  const [hostGone, setHostGone] = useState(false)

  const fetchHost = useCallback(
    (signal: AbortSignal) => (hostApp ? getHost(hostApp, hostType, hostId, { signal }) : Promise.resolve(null)),
    [hostApp, hostType, hostId],
  )
  const lookup = useResource(fetchHost)
  const lookedUp = lookup.data?.host ?? null

  let problem: HostProblem | null = null
  if (hostRef !== null) {
    if (lookup.status === 'error') problem = hostProblemOf(lookup.error)
    else if (hostGone) problem = 'notFound'
    else if (lookedUp !== null && (lookedUp.state === 'closed' || lookedUp.state === 'missing')) problem = 'notFound'
    else if (lookedUp !== null && lookedUp.state === 'unavailable') problem = 'unavailable'
  }

  return {
    lookedUp,
    problem,
    retry: lookup.retry,
    /** The entity / link names of the host's app and type, for copy. */
    names: hostNames(hosts, hostApp, hostType),
    /** "<Entity> · <title>", `missing` while the record or the registry is still loading, null without a host. */
    hostText: lookedUp ? describeHost(lookedUp, hosts) : null,
    markGone: () => setHostGone(true),
    clearGone: () => setHostGone(false),
  }
}

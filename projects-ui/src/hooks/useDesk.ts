import { createContext, createElement, useCallback, useContext } from 'react'
import type { ReactNode } from 'react'
import { getDesk, isDeskNotFound } from '../lib/deskApi'
import type { DeskView } from '../lib/deskApi'
import { useResource } from './useResource'
import type { ResourceState } from './useResource'

/**
 * useDesk — the project's service desk, read ONCE per project page and shared by every surface that needs it (design
 * D-3: the Desk card now, the Tasks card's filter and the task form's owner picker later), so they cannot disagree after a
 * write.
 *
 * `data` is the desk, or `null` when the project has none (404 `desk_not_found`, a normal answer). `enabled` is false for
 * a project that cannot have a desk (an internal one, D-2, AC-1.4): no request is made and `data` is `null`. A `retry`
 * keeps the desk on screen while it is read again (`keepDataOnRetry`), so a card catching up with a colleague's write or a
 * closed project does not flash a skeleton.
 */
export function useDesk(projectId: string, enabled: boolean): ResourceState<DeskView | null> {
  const load = useCallback(
    async (signal: AbortSignal): Promise<DeskView | null> => {
      if (!enabled) return null
      try {
        return await getDesk(projectId, { signal })
      } catch (failure) {
        if (isDeskNotFound(failure)) return null
        throw failure
      }
    },
    [projectId, enabled],
  )
  return useResource(load, { keepDataOnRetry: true })
}

const DeskContext = createContext<ResourceState<DeskView | null> | null>(null)

/**
 * DeskProvider — reads the desk once (`useDesk`) and offers it to the cards below it. The state lives in this component,
 * not in the page, so the answer arriving re-renders only the surfaces that use the desk: the page's other cards keep
 * their own timing (the Team card's focus rule after a reload depends on it).
 */
export function DeskProvider({
  projectId,
  enabled,
  children,
}: {
  projectId: string
  enabled: boolean
  children: ReactNode
}) {
  return createElement(DeskContext.Provider, { value: useDesk(projectId, enabled) }, children)
}

/** The desk the page's `DeskProvider` read. */
export function useDeskResource(): ResourceState<DeskView | null> {
  const desk = useContext(DeskContext)
  if (desk === null) throw new Error('useDeskResource needs a DeskProvider above it')
  return desk
}

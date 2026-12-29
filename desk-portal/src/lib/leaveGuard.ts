/**
 * Unsaved work on the page: while something holds it, going to another page, signing out and closing the tab ask
 * first. components/LeaveGuard asks the question.
 */
import { createContext, useContext, useEffect, useRef } from 'react'

export type Guard = { discard?: () => void }

export type LeaveGuard = {
  /** Holds the page; returns the release. */
  hold: (guard: Guard) => () => void
  /** True when the guest may go: at once when nothing holds the page, else after their answer. */
  confirm: () => Promise<boolean>
}

export const LeaveGuardContext = createContext<LeaveGuard | null>(null)

export function useLeaveGuard(): LeaveGuard {
  const guard = useContext(LeaveGuardContext)
  if (!guard) throw new Error('useLeaveGuard needs a LeaveGuardProvider')
  return guard
}

/** `discard` runs when the guest chooses to lose what is held. */
export function useUnsavedWork(active: boolean, discard?: () => void): void {
  const { hold } = useLeaveGuard()
  const latest = useRef(discard)
  useEffect(() => {
    latest.current = discard
  })
  useEffect(() => (active ? hold({ discard: () => latest.current?.() }) : undefined), [active, hold])
}

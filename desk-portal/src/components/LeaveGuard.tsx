import { ConfirmDialog } from '@operai/ui'
import { useBlocker } from '@tanstack/react-router'
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { LeaveGuardContext, type Guard } from '../lib/leaveGuard'
import { useStrings } from '../lib/localeContext'

/** Asks "Discard your changes?". The dialog has its own form, so it stands beside the page (ADR 20261118). */
export function LeaveGuardProvider({ children }: { children: ReactNode }) {
  const t = useStrings().newTicket
  const guards = useRef(new Set<Guard>())
  const answer = useRef<((leave: boolean) => void) | null>(null)
  const [asking, setAsking] = useState(false)

  const settle = useCallback((leave: boolean) => {
    answer.current?.(leave)
    answer.current = null
    setAsking(false)
  }, [])

  const confirm = useCallback(() => {
    if (guards.current.size === 0) return Promise.resolve(true)
    answer.current?.(false)
    setAsking(true)
    return new Promise<boolean>((resolve) => {
      answer.current = resolve
    })
  }, [])

  const hold = useCallback(
    (guard: Guard) => {
      guards.current.add(guard)
      return () => {
        guards.current.delete(guard)
        // Not at once: a holder that lets go and holds again in one commit has not left.
        queueMicrotask(() => {
          if (guards.current.size === 0) settle(false)
        })
      }
    },
    [settle],
  )

  useBlocker({
    shouldBlockFn: async ({ current, next }) => current.pathname !== next.pathname && !(await confirm()),
    enableBeforeUnload: () => guards.current.size > 0,
  })

  const value = useMemo(() => ({ hold, confirm }), [hold, confirm])
  return (
    <LeaveGuardContext.Provider value={value}>
      {children}
      {asking && (
        <ConfirmDialog
          title={t.discardTitle}
          confirmLabel={t.discard}
          busyLabel={t.discard}
          cancelLabel={t.keepEditing}
          closeLabel={t.close}
          busy={false}
          error={null}
          onCancel={() => settle(false)}
          onConfirm={() => {
            guards.current.forEach((guard) => guard.discard?.())
            settle(true)
          }}
        >
          {t.discardBody}
        </ConfirmDialog>
      )}
    </LeaveGuardContext.Provider>
  )
}

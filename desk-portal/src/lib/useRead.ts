/**
 * One read for as long as the component lives: whoever uses it is keyed by what is read, so that an answer can
 * never land on another desk, tab or ticket.
 */
import { useCallback, useEffect, useState } from 'react'

export type Read<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; error: unknown }

/** `load` must be stable. `reload` keeps what is shown while it asks again; `retry` shows that it is loading. */
export function useRead<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [read, setRead] = useState<Read<T>>({ status: 'loading' })
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).then(
      (data) => !controller.signal.aborted && setRead({ status: 'ok', data }),
      (error: unknown) => !controller.signal.aborted && setRead({ status: 'error', error }),
    )
    return () => controller.abort()
  }, [load, asked])

  const reload = useCallback(() => setAsked((count) => count + 1), [])
  const retry = useCallback(() => {
    setRead({ status: 'loading' })
    reload()
  }, [reload])

  /** Shows what a write answered with, at once. */
  const put = useCallback((data: T) => setRead({ status: 'ok', data }), [])

  // A page brought back by Back or Forward holds what it showed: it is read again (AC-6.7).
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) retry()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [retry])

  return { read, reload, retry, put }
}

/**
 * Holds the session above the router, so that no navigation reads it anew or forgets it. All of it is memory: a
 * reload asks `/me` again, and the session itself is a cookie no script can read.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, portalApi, type ApiRequest } from '../lib/api'
import { SessionContext, type ReadOutcome, type Session, type SessionState } from '../lib/session'
import { readDefaultTitle } from '../lib/title'
import type { Me } from '../lib/types'

const isRefusal = (error: unknown, status: number, code: string) =>
  error instanceof ApiError && error.status === status && error.code === code

const outcomeOf = (error: unknown): ReadOutcome => {
  if (isRefusal(error, 401, 'sign_in_required')) return 'unauthorized'
  if (isRefusal(error, 403, 'no_desk')) return 'no_desk'
  return 'failed'
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' })
  const [checking, setChecking] = useState(false)
  const [stale, setStale] = useState(false)
  const [signingOut, setSigningOut] = useState<Session['signingOut']>('idle')
  // What callbacks read: a transition is decided on what is true now, not on the last render.
  const current = useRef(state)
  /** Only the answer to the latest `/me` is applied. */
  const reads = useRef(0)
  /** Counts sign-ins and sign-outs, so that a late refusal of an earlier session's request changes nothing. */
  const generation = useRef(0)
  const holds = useRef(0)
  const signOutRunning = useRef(false)
  const [defaultTitle, setDefaultTitle] = useState<string | null>(null)
  /** `/title` is asked beside `/me` until it has answered once; never two questions at a time. */
  const title = useRef({ asking: false, answered: false })

  const askTitle = useCallback(() => {
    if (title.current.asking || title.current.answered) return
    title.current.asking = true
    void readDefaultTitle((signal) => portalApi<unknown>('/title', { signal })).then((heard) => {
      title.current = { asking: false, answered: heard.answered }
      setDefaultTitle(heard.title)
    })
  }, [])

  const put = useCallback((next: SessionState) => {
    current.current = next
    setState(next)
    setChecking(false)
    setStale(false)
    if (next.status !== 'signed_in') setSigningOut('idle')
  }, [])

  /** The server says there is no session. */
  const ended = useCallback(() => {
    const before = current.current
    if (before.status === 'signed_in') {
      put(holds.current > 0 ? { ...before, expired: true } : { status: 'signed_out', notice: 'ended' })
    } else if (before.status === 'no_desk') {
      put({ status: 'signed_out', notice: 'ended' })
    } else if (before.status !== 'signed_out') {
      // A first visit: there was no session to speak of.
      put({ status: 'signed_out', notice: null })
    } else {
      // A restored sign-in page, told again that there is no session: there was nothing to check.
      setChecking(false)
    }
  }, [put])

  const noDesk = useCallback(() => {
    const before = current.current
    const email = before.status === 'signed_in' ? before.me.email : before.status === 'no_desk' ? before.email : null
    put({ status: 'no_desk', email })
  }, [put])

  const read = useCallback(async (): Promise<ReadOutcome> => {
    const question = ++reads.current
    askTitle()
    try {
      const me = await portalApi<Me>('/me')
      if (question !== reads.current) return 'signed_in'
      const before = current.current
      if (before.status !== 'signed_in' || before.expired) generation.current += 1
      put({ status: 'signed_in', me, expired: false })
      return 'signed_in'
    } catch (error) {
      const outcome = outcomeOf(error)
      if (question !== reads.current) return outcome
      const { status } = current.current
      if (outcome === 'unauthorized') ended()
      else if (outcome === 'no_desk') noDesk()
      else if (status === 'loading' || status === 'failed') put({ status: 'failed' })
      else setStale(true)
      return outcome
    }
  }, [put, ended, noDesk, askTitle])

  const retry = useCallback(() => {
    put({ status: 'loading' })
    void read()
  }, [put, read])

  const signOut = useCallback(async () => {
    if (signOutRunning.current) return false
    signOutRunning.current = true
    setSigningOut('busy')
    try {
      await portalApi('/sign-out', { method: 'POST' })
    } catch (error) {
      // The cookie can only be cleared by the server: without its answer the guest is still signed in.
      if (!(error instanceof ApiError && error.status >= 200 && error.status < 300)) {
        setSigningOut('failed')
        return false
      }
    } finally {
      signOutRunning.current = false
    }
    reads.current += 1
    generation.current += 1
    put({ status: 'signed_out', notice: 'signed_out' })
    return true
  }, [put])

  const request = useCallback(
    async <T,>(path: `/${string}`, options?: ApiRequest): Promise<T> => {
      const asked = generation.current
      try {
        return await portalApi<T>(path, options)
      } catch (error) {
        if (asked === generation.current && current.current.status === 'signed_in') {
          if (isRefusal(error, 401, 'sign_in_required')) {
            reads.current += 1
            ended()
          } else if (isRefusal(error, 403, 'no_desk')) {
            reads.current += 1
            noDesk()
          } else if (isRefusal(error, 404, 'desk_not_found')) {
            void read()
          }
        }
        throw error
      }
    },
    [ended, noDesk, read],
  )

  const hold = useCallback(() => {
    holds.current += 1
    return () => {
      holds.current -= 1
      // Not at once: a form that lets go and holds again in the same commit has not left.
      queueMicrotask(() => {
        const now = current.current
        if (holds.current === 0 && now.status === 'signed_in' && now.expired) {
          put({ status: 'signed_out', notice: 'ended' })
        }
      })
    }
  }, [put])

  useEffect(() => {
    queueMicrotask(() => void read())
  }, [read])

  // A page brought back by Back or Forward still shows what it showed: ask again before it is shown (US-3 step 7).
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      setChecking(true)
      void read()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [read])

  const session = useMemo(
    () => ({ state, defaultTitle, checking, stale, signingOut, read, retry, signOut, request, hold }),
    [state, defaultTitle, checking, stale, signingOut, read, retry, signOut, request, hold],
  )
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>
}

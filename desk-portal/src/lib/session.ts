/**
 * The guest's session as the page knows it: what `GET /me` last said. Held in memory only — the session itself is a
 * cookie no script can read. components/SessionProvider keeps it; pages read it here.
 */
import { createContext, useContext, useEffect } from 'react'
import type { ApiRequest } from './api'
import type { Me } from './types'

export type SessionState =
  /** `/me` has not answered yet. */
  | { status: 'loading' }
  /** `/me` could not be read. NOT signed out: nothing leads to sign-in from here. */
  | { status: 'failed' }
  /** `notice`: the line sign-in shows above its form; null on a first visit. */
  | { status: 'signed_out'; notice: 'ended' | 'signed_out' | null }
  /** `expired`: the session ended under a form that asked to stay (S8). `me` is who it was. */
  | { status: 'signed_in'; me: Me; expired: boolean }
  /** `email` only if the page already held it: the refusal carries none (R-T18). */
  | { status: 'no_desk'; email: string | null }

/** What one read of `/me` answered. */
export type ReadOutcome = 'signed_in' | 'no_desk' | 'unauthorized' | 'failed'

export type Session = {
  state: SessionState
  /** The deployment's default title (US-10); `null` until the server has been heard, or given up on. */
  defaultTitle: string | null
  /** The page came back from the Back cache and `/me` has not answered yet: show nothing of the guest. */
  checking: boolean
  /** A read of `/me` failed while a page was on screen. */
  stale: boolean
  signingOut: 'idle' | 'busy' | 'failed'
  /** Reads `/me`. What is on screen stays while it runs. */
  read: () => Promise<ReadOutcome>
  /** After a failed first read: back to loading, and read again. */
  retry: () => void
  /** True when the guest is signed out; false when they are still signed in. */
  signOut: () => Promise<boolean>
  /**
   * The request every page of a signed-in guest makes: `portalApi`, plus what a refusal means for the session — 401
   * ends it, 403 `no_desk` leaves no desk, 404 `desk_not_found` reads `/me` again (R-N8). It still rejects with the
   * `ApiError`.
   */
  request: <T = void>(path: `/${string}`, request?: ApiRequest) => Promise<T>
  /** Keeps the page on screen if the session ends; returns the release. Use `useKeepOnSessionEnd`. */
  hold: () => () => void
}

export const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useSession needs a SessionProvider')
  return session
}

/**
 * A form with something typed: if the session ends, it stays and the guest signs in again over it (S8), instead of
 * being led to sign-in and losing what they wrote.
 */
export function useKeepOnSessionEnd(active: boolean): void {
  const { hold } = useSession()
  useEffect(() => (active ? hold() : undefined), [active, hold])
}

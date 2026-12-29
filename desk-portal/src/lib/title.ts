/**
 * The title guests see (US-10, design § Which title, when): a desk's own on its pages, else the default one, which
 * only projects-api knows. A title is shown only once it is the right one, so «none yet» is one of the answers.
 */
import { createContext, useContext, useLayoutEffect } from 'react'
import type { SessionState } from './session'

/** The spec's words, for a server that does not say which default it has. index.html has them too. */
export const BUILT_IN_TITLE = 'Service desk WellD'

export const TITLE_WAIT_MS = 5000

export type DefaultTitle = {
  title: string
  /** False: the built-in one stands in, and the server is asked again. */
  answered: boolean
}

/** Asks `GET /title`. It never rejects; after 5 s it gives up, and a later answer changes nothing. */
export function readDefaultTitle(ask: (signal: AbortSignal) => Promise<unknown>): Promise<DefaultTitle> {
  const standIn: DefaultTitle = { title: BUILT_IN_TITLE, answered: false }
  const controller = new AbortController()
  return new Promise((resolve) => {
    const giveUp = setTimeout(() => {
      controller.abort()
      resolve(standIn)
    }, TITLE_WAIT_MS)
    const settle = (answer: DefaultTitle) => {
      clearTimeout(giveUp)
      resolve(answer)
    }
    ask(controller.signal).then(
      (body) => {
        const title = (body as { title?: unknown } | null | undefined)?.title
        settle(typeof title === 'string' && title.trim() !== '' ? { title, answered: true } : standIn)
      },
      () => settle(standIn),
    )
  })
}

/** What the screen on show says about its title: a desk's own, or (`null`) the default. */
export type TitleClaim = { own: string | null }

export type TitleSituation = {
  status: SessionState['status']
  /** The page came back by Back or Forward and `/me` has not said who is there. */
  checking: boolean
  stale: boolean
  claim: TitleClaim | null
  /** `null`: the server has not been heard yet. */
  defaultTitle: string | null
}

/** The title of the header and the tab; `null` while the right one is not known. */
export function shownTitle({ status, checking, stale, claim, defaultTitle }: TitleSituation): string | null {
  // Nothing of the desk just left is shown until `/me` has said who is there; if it cannot be read, the default.
  if (checking) return stale ? defaultTitle : null
  // No desk's page can be on show, whatever a screen on its way out still says.
  if (status === 'signed_out' || status === 'no_desk' || status === 'failed') return defaultTitle
  if (!claim) return null
  return claim.own ?? defaultTitle
}

type FrameTitle = {
  claim: (claim: TitleClaim | null) => void
  /** The kind of screen, for the tab: never anything personal. */
  nameScreen: (screen: string | null) => void
}

/** Provided by the frame, which alone draws the title and writes the tab's. */
export const FrameTitleContext = createContext<FrameTitle>({ claim: () => {}, nameScreen: () => {} })

/**
 * The screen on show says which title it has, and takes it back when it leaves. A layout effect, so that no page
 * is painted with another's.
 */
export function useClaimTitle(own: string | null): void {
  const { claim } = useContext(FrameTitleContext)
  useLayoutEffect(() => {
    claim({ own })
    return () => claim(null)
  }, [claim, own])
}

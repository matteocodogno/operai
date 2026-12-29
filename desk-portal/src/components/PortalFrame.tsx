import { Banner, Button, type Locale } from '@operai/ui'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { privacyNoticeUrl } from '../config'
import { useLeaveGuard } from '../lib/leaveGuard'
import { useLocale, useStrings } from '../lib/localeContext'
import { useDocumentTitle } from '../lib/screens'
import { useSession } from '../lib/session'
import { BUILT_IN_TITLE, FrameTitleContext, shownTitle, type TitleClaim } from '../lib/title'
import { DeskMenu } from './DeskMenu'
import { LeaveGuardProvider } from './LeaveGuard'
import { Screen } from './Screen'
import { UploadsProvider } from './UploadsProvider'

const MAIN_ID = 'portal-main'

/**
 * PortalFrame — what every page and state of the portal stands in (AC-3.11): the title, the language button, the one
 * `<main>` and the link to the privacy notice; for a signed-in guest also the desk menu (two desks or more), their
 * address and Sign out. No Operai chrome and no link into Operai (AC-3.10). The column is the library's narrow one
 * everywhere, so the width never jumps between screens.
 */
export function PortalFrame({ children }: { children: ReactNode }) {
  // Above the pages and kept across them: unsaved work, and the files of a new ticket on their way.
  return (
    <LeaveGuardProvider>
      <UploadsProvider>
        <Frame>{children}</Frame>
      </UploadsProvider>
    </LeaveGuardProvider>
  )
}

function Frame({ children }: { children: ReactNode }) {
  const guard = useLeaveGuard()
  const { locale, setLocale } = useLocale()
  const t = useStrings().frame
  const retry = useStrings().states.retry
  const { state, defaultTitle, checking, stale, signingOut, signOut } = useSession()
  // What the screen on show says of its title and its kind (US-10).
  const [claim, setClaim] = useState<TitleClaim | null>(null)
  const [screen, setScreen] = useState<string | null>(null)
  const frameTitle = useMemo(() => ({ claim: setClaim, nameScreen: setScreen }), [])
  const title = shownTitle({ status: state.status, checking, stale, claim, defaultTitle })
  useDocumentTitle(screen, title, defaultTitle ?? BUILT_IN_TITLE)
  // From the router's state, not `useParams`: the frame also stands in the views where no route has matched yet.
  const deskId = useRouterState({
    select: (router) => (router.matches.at(-1)?.params as { deskId?: string } | undefined)?.deskId,
  })
  const navigate = useNavigate()
  const signedIn = state.status === 'signed_in' || state.status === 'no_desk'
  // Nothing of the guest is shown before a restored page has asked again who they are.
  const known = signedIn && !checking
  const email = !known ? null : state.status === 'signed_in' ? state.me.email : state.email
  const desks = known && state.status === 'signed_in' ? state.me.desks : []
  const leave = async () => {
    if (!(await guard.confirm())) return
    if (await signOut()) await navigate({ to: '/sign-in' })
  }
  const main = useRef<HTMLElement>(null)
  const other: Locale = locale === 'en' ? 'it' : 'en'

  return (
    <FrameTitleContext.Provider value={frameTitle}>
      <div className="flex min-h-full flex-col">
        <a
          href={`#${MAIN_ID}`}
          className="link sr-only focus:not-sr-only focus:px-6 focus:py-2"
          onClick={(event) => {
            // Focus alone: no history entry, the address stays the router's.
            event.preventDefault()
            main.current?.focus()
          }}
        >
          {t.skipToContent}
        </a>
        <header className="border-b border-rule bg-ink-soft">
          <div className="tool-width-narrow">
            <div className="tool-container flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex max-w-full min-w-0 flex-wrap items-center gap-3">
                {/* One line is kept while there is none; a long one wraps inside its words and is never cut. */}
                <span
                  className="min-h-6 max-w-full min-w-0 font-disp text-base font-bold text-text wrap-anywhere"
                  translate="no"
                >
                  {title !== null && <bdi>{title}</bdi>}
                </span>
                {desks.length > 1 && <DeskMenu desks={desks} currentId={deskId} />}
              </div>
              <div className="flex max-w-full min-w-0 flex-wrap items-center gap-3">
                {email && (
                  <span className="max-w-full min-w-0 truncate text-xs text-soft" title={email}>
                    {email}
                  </span>
                )}
                <Button variant="ghost" size="sm" lang={other} onClick={() => setLocale(other)}>
                  {t.otherLanguage}
                </Button>
                {signedIn && (
                  <Button variant="ghost" size="sm" busy={signingOut === 'busy'} onClick={() => void leave()}>
                    {signingOut === 'busy' ? t.signingOut : t.signOut}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </header>
        <main id={MAIN_ID} ref={main} tabIndex={-1} className="flex-1 focus:outline-none">
          {signingOut === 'failed' && (
            <Screen>
              <Banner tone="danger" retryLabel={retry} onRetry={() => void leave()}>
                {t.signOutFailed}
              </Banner>
            </Screen>
          )}
          {children}
        </main>
        <footer className="border-t border-rule">
          <div className="tool-width-narrow">
            <div className="tool-container py-4 text-xs">
              <a className="link inline-block py-1" href={privacyNoticeUrl()} target="_blank" rel="noreferrer">
                {t.privacyNotice} <span className="visually-hidden">{t.opensInNewTab}</span>
              </a>
            </div>
          </div>
        </footer>
      </div>
    </FrameTitleContext.Provider>
  )
}

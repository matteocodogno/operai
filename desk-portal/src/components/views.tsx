/** The router's own views: the frame, and what stands in it while a page is loading, has failed or does not exist. */
import { StatePanel, buttonClassName } from '@operai/ui'
import { Link, Outlet, useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { useStrings } from '../lib/localeContext'
import { useScreenFocus } from '../lib/screens'
import { useClaimTitle } from '../lib/title'
import { PortalFrame } from './PortalFrame'
import { RetryLoad } from './RetryLoad'
import { Screen } from './Screen'
import { StartingView } from './StartingView'

/**
 * A page that could not be shown. It says nothing of the error, and it never leads to sign-in, which would read as
 * being signed out.
 */
export function FailedView({ reset }: ErrorComponentProps) {
  const router = useRouter()
  // The page that had a title of its own is gone (AC-10.9).
  useClaimTitle(null)
  return (
    <RetryLoad
      onRetry={() => {
        reset()
        void router.invalidate()
      }}
    />
  )
}

export function NotFoundView() {
  const t = useStrings().states
  // Recorded as a screen, so that the way back focuses the heading it returns to.
  useScreenFocus('not-found')
  useClaimTitle(null)
  return (
    <Screen>
      <StatePanel
        title={t.notFound}
        headingLevel={1}
        focusOnMount
        action={
          <Link to="/" className={buttonClassName({ variant: 'secondary' })}>
            {t.goToDesks}
          </Link>
        }
      />
    </Screen>
  )
}

export function RootView() {
  return (
    <PortalFrame>
      <Outlet />
    </PortalFrame>
  )
}

/** The root's pending and error views REPLACE the root component, so they bring the frame with them. */
export function RootStartingView() {
  return (
    <PortalFrame>
      <StartingView />
    </PortalFrame>
  )
}

export function RootFailedView(props: ErrorComponentProps) {
  return (
    <PortalFrame>
      <FailedView {...props} />
    </PortalFrame>
  )
}

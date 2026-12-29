/** Every page that needs a session stands under this: it shows the page only to a signed-in guest. */
import { Outlet, useRouter, useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'
import { RetryLoad } from '../components/RetryLoad'
import { SignInAgain } from '../components/SignInAgain'
import { StartingView } from '../components/StartingView'
import { safeNext } from '../lib/next'
import { useSession } from '../lib/session'
import { NoAccessPage } from './NoAccessPage'

export function GuestLayout() {
  const { state, checking, stale, read, retry } = useSession()
  const router = useRouter()
  const pathname = useRouterState({ select: (router) => router.location.pathname })
  const notice = state.status === 'signed_out' ? state.notice : undefined

  // An effect, not `<Navigate>`, which would run again as the address changes under it and lose `next`.
  useEffect(() => {
    if (notice === undefined) return
    const { href, pathname } = router.history.location
    if (pathname === '/sign-in') return
    // After a sign-out nothing of the last guest's path is carried over to whoever signs in next.
    const next = notice === 'signed_out' || href === '/' ? undefined : safeNext(href)
    void router.navigate({ to: '/sign-in', search: { next }, replace: true })
  }, [notice, pathname, router])

  if (state.status === 'failed') return <RetryLoad onRetry={retry} />
  if (state.status === 'no_desk') return <NoAccessPage />
  if (state.status !== 'signed_in') return <StartingView />
  return (
    <>
      {stale && <RetryLoad onRetry={() => void read()} />}
      {checking && !stale && <StartingView />}
      <SignInAgain />
      {/* Hidden, not unmounted, while checking: what is typed stays. Another address starts the pages anew. */}
      <div key={state.me.email} hidden={checking}>
        <Outlet />
      </div>
    </>
  )
}

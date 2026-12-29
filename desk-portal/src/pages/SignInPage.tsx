import { Banner, ToolLayout } from '@operai/ui'
import { useRouter, useSearch } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { RetryLoad } from '../components/RetryLoad'
import { SignInSteps } from '../components/SignInSteps'
import { StartingView } from '../components/StartingView'
import { useStrings } from '../lib/localeContext'
import { useScreenFocus, useTabTitle } from '../lib/screens'
import { useSession } from '../lib/session'
import { NoAccessPage } from './NoAccessPage'

export function SignInPage() {
  const { state, retry } = useSession()
  const router = useRouter()
  const { next } = useSearch({ from: '/sign-in' })
  // An ended session kept for a form is not one to leave this page with.
  const signedIn = state.status === 'signed_in' && !state.expired

  // Signed in, on arrival or just now: on to the page that was asked for.
  // Only while the address is still this page's: it stays mounted for a moment after moving on, with `next` gone.
  useEffect(() => {
    if (signedIn && router.history.location.pathname === '/sign-in') router.history.replace(next ?? '/')
  }, [signedIn, next, router])

  if (state.status === 'failed') return <RetryLoad onRetry={retry} />
  if (state.status === 'no_desk') return <NoAccessPage />
  if (state.status !== 'signed_out') return <StartingView />
  return <SignInScreen notice={state.notice} />
}

function SignInScreen({ notice }: { notice: 'ended' | 'signed_out' | null }) {
  const t = useStrings()
  const heading = useRef<HTMLHeadingElement>(null)
  useScreenFocus('sign-in', heading)
  useTabTitle(t.signIn.title)

  return (
    <ToolLayout width="narrow" title={t.signIn.title} titleRef={heading} focusableTitle>
      <div className="flex flex-col gap-4">
        {notice && <Banner tone="info">{notice === 'ended' ? t.session.ended : t.session.signedOut}</Banner>}
        <SignInSteps />
      </div>
    </ToolLayout>
  )
}

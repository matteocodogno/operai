/**
 * S8: the session ended under a form that asked to stay. The guest signs in again over it, as the same address —
 * another person's session must never send this content — and nothing typed is touched. It stands beside the page,
 * never inside its form (ADR 20261118, a dialog's form beside the page's).
 */
import { Banner, Button, Dialog } from '@operai/ui'
import { useLayoutEffect, useRef, useState } from 'react'
import { useStrings } from '../lib/localeContext'
import { useSession } from '../lib/session'
import { Screen } from './Screen'
import { SignInSteps } from './SignInSteps'

export function SignInAgain() {
  const { state } = useSession()
  return state.status === 'signed_in' && state.expired ? <Expired email={state.me.email} /> : null
}

function Expired({ email }: { email: string }) {
  const t = useStrings().session
  const [closed, setClosed] = useState(false)
  const [busy, setBusy] = useState(false)

  // The button that sent: read before the dialog takes the focus (layout effects run first), given back at the end.
  // The dialog does this itself only while it is the one first opened.
  const sender = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const active = document.activeElement
    if (!sender.current && active instanceof HTMLElement && active !== document.body) sender.current = active
    return () => {
      if (sender.current?.isConnected) sender.current.focus()
    }
  }, [])
  // On every close: a dialog opened again from the warning took that button for its opener, and it is gone.
  useLayoutEffect(() => {
    if (closed) sender.current?.focus()
  }, [closed])

  if (closed) {
    return (
      <Screen>
        <Banner
          tone="warning"
          live="polite"
          actions={
            <Button size="sm" onClick={() => setClosed(false)}>
              {t.signInAgain}
            </Button>
          }
        >
          {t.notSignedIn}
        </Banner>
      </Screen>
    )
  }

  return (
    <Dialog
      title={t.againTitle}
      closeLabel={t.close}
      onClose={() => setClosed(true)}
      busy={busy}
      dismissOnBackdrop={false}
      scrollBody
    >
      <SignInSteps fixedEmail={email} onBusyChange={setBusy} />
    </Dialog>
  )
}

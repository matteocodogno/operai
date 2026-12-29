/**
 * The email step and the code step (design S1 and S2). The address and the code live in this component's memory and
 * nowhere else: not in the address bar, not in storage, not in the console. The form has no named field, so that even
 * a submission the script did not stop could carry neither.
 *
 * Nothing here depends on whether the address is listed: every accepted request for a code leads to the same step
 * with the same words (AC-3.2), and every failed code gets one message.
 *
 * With `fixedEmail` it is the form of the dialog that signs in again (S8): that address only, read-only, its body
 * scrolling so that the buttons stay above an on-screen keyboard.
 */
import { Banner, Button, Field } from '@operai/ui'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ApiError, portalApi } from '../lib/api'
import { useStrings } from '../lib/localeContext'
import { useSession } from '../lib/session'

/** No stricter than the server, which refuses what else it does not take. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CODE = /^[0-9]{8}$/

/** A mail app may group the digits with spaces or dashes of any kind. */
const digitsOf = (typed: string) => typed.replace(/[\s\p{Pd}]/gu, '')

/** Why the last attempt did not work, kept as a code so that a language switch retranslates it. */
type Failure =
  | { kind: 'refused' }
  | { kind: 'too_many'; minutes: number | null }
  | { kind: 'unavailable' }
  | { kind: 'request' }
  | { kind: 'no_cookie' }
  | { kind: 'unconfirmed' }

type Focus = { field: 'email' | 'code'; select?: boolean }

const BUTTON = 'w-full min-[30rem]:w-auto'
/** Primary first: above the others on a narrow window, left of them otherwise. */
const ACTIONS = 'flex flex-col items-stretch gap-3 min-[30rem]:flex-row min-[30rem]:flex-wrap min-[30rem]:items-center'

type Props = {
  /** Signing in again: the address of the guest whose page this is. */
  fixedEmail?: string
  onBusyChange?: (busy: boolean) => void
}

export function SignInSteps({ fixedEmail, onBusyChange }: Props) {
  const inDialog = fixedEmail !== undefined
  const t = useStrings().signIn
  const states = useStrings().states
  const { read } = useSession()
  const sentenceId = useId()

  const [step, setStep] = useState<'email' | 'code'>('email')
  /** True when the code step was reached by asking for a code; false for "I already have a code". */
  const [asked, setAsked] = useState(false)
  const [email, setEmail] = useState(fixedEmail ?? '')
  const [code, setCode] = useState('')
  const [emailInvalid, setEmailInvalid] = useState(false)
  const [codeIncomplete, setCodeIncomplete] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [sentAgain, setSentAgain] = useState(false)
  const [busy, setBusy] = useState<'send' | 'verify' | null>(null)
  const running = useRef(false)

  const emailRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const [focus, setFocus] = useState<Focus | null>(null)
  useEffect(() => {
    if (!focus) return
    const field = focus.field === 'email' ? emailRef.current : codeRef.current
    field?.focus()
    if (focus.select) field?.select()
  }, [focus])

  const emailShown = step === 'email' || !asked

  const clearMessages = () => {
    setFailure(null)
    setSentAgain(false)
    setEmailInvalid(false)
    setCodeIncomplete(false)
  }

  const goTo = (next: 'email' | 'code') => {
    clearMessages()
    setCode('')
    setAsked(false)
    setStep(next)
    setFocus({ field: inDialog && next === 'code' ? 'code' : 'email' })
  }

  /** The address to send, or null after saying it is not one. */
  const address = () => {
    // The server's own stored form: not for this page to judge.
    if (fixedEmail !== undefined) return fixedEmail
    const value = email.trim()
    if (EMAIL.test(value) && value.length <= 254) return value
    setEmailInvalid(true)
    setFocus({ field: 'email' })
    return null
  }

  /** One request at a time: a busy button does not stop a form from being submitted again. */
  const run = async (kind: 'send' | 'verify', work: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    setBusy(kind)
    onBusyChange?.(true)
    try {
      await work()
    } finally {
      running.current = false
      setBusy(null)
      onBusyChange?.(false)
    }
  }

  /** True when the request went through (a success whose body cannot be read is one). */
  const post = async (path: '/sign-in/code' | '/sign-in/verify', body: object): Promise<boolean> => {
    try {
      await portalApi(path, { method: 'POST', body })
      return true
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.status >= 200 && error.status < 300) return true
      explain(path, error)
      return false
    }
  }

  const explain = (path: string, error: ApiError) => {
    const verifying = path === '/sign-in/verify'
    if (verifying && error.status === 401 && error.code === 'sign_in_failed') {
      setFailure({ kind: 'refused' })
      setFocus({ field: 'code', select: true })
    } else if (verifying && error.status === 429) {
      const seconds = error.retryAfterSeconds
      setFailure({ kind: 'too_many', minutes: seconds ? Math.ceil(seconds / 60) : null })
    } else if (error.status === 503 && error.code === 'desk_unconfigured') {
      setFailure({ kind: 'unavailable' })
    } else if (error.code === 'validation_failed' && error.field === 'email') {
      setEmailInvalid(true)
      setFocus({ field: 'email' })
    } else if (error.code === 'validation_failed' && error.field === 'code') {
      setCodeIncomplete(true)
      setFocus({ field: 'code' })
    } else {
      setFailure({ kind: 'request' })
    }
  }

  const sendCode = () => {
    const to = address()
    if (!to) return
    void run('send', async () => {
      clearMessages()
      if (!(await post('/sign-in/code', { email: to }))) return
      setEmail(to)
      setCode('')
      if (step === 'email') {
        setAsked(true)
        setStep('code')
      } else {
        setSentAgain(true)
      }
      setFocus({ field: 'code' })
    })
  }

  /** Asks `/me` whether the browser kept the cookie. A yes (or no desk left) moves the portal on by itself. */
  const confirm = async () => {
    const outcome = await read()
    if (outcome === 'unauthorized') setFailure({ kind: 'no_cookie' })
    else if (outcome === 'failed') setFailure({ kind: 'unconfirmed' })
  }

  const verify = () => {
    const to = address()
    if (!to) return
    if (!CODE.test(code)) {
      clearMessages()
      setCodeIncomplete(true)
      setFocus({ field: 'code' })
      return
    }
    void run('verify', async () => {
      clearMessages()
      if (await post('/sign-in/verify', { email: to, code })) await confirm()
    })
  }

  const submit = (event: FormEvent) => {
    // First: nothing below may leave the browser to submit the form itself.
    event.preventDefault()
    if (step === 'email') sendCode()
    else verify()
  }

  const content = (
    <>
      {step === 'email' && <p className="text-sm text-soft">{t.intro}</p>}
      {step === 'code' && asked && (
        <p id={sentenceId} className="text-sm wrap-anywhere">
          {t.sentTo(email)}
        </p>
      )}

      {failure?.kind === 'unavailable' && <Banner tone="warning">{t.unavailable}</Banner>}
      {failure?.kind === 'request' && <Banner tone="danger">{t.requestFailed}</Banner>}
      {failure?.kind === 'no_cookie' && <Banner tone="danger">{t.noCookie}</Banner>}
      {failure?.kind === 'too_many' && <Banner tone="danger">{t.tooMany(failure.minutes)}</Banner>}
      {failure?.kind === 'unconfirmed' && (
        <Banner tone="warning" retryLabel={states.retry} onRetry={() => void run('verify', confirm)}>
          {states.loadFailed}
        </Banner>
      )}

      {emailShown && (
        <Field label={t.email} required error={emailInvalid ? t.emailInvalid : undefined}>
          {(control) => (
            <input
              {...control}
              ref={emailRef}
              type="email"
              autoComplete="email"
              autoCapitalize="off"
              spellCheck={false}
              className="w-full"
              value={email}
              readOnly={inDialog || busy !== null}
              onChange={(event) => {
                setEmail(event.target.value)
                setEmailInvalid(false)
              }}
            />
          )}
        </Field>
      )}

      {step === 'code' && (
        <Field
          label={t.code}
          required
          hint={t.codeHint}
          error={codeIncomplete ? t.codeIncomplete : failure?.kind === 'refused' ? t.refused : undefined}
          errorRole="alert"
        >
          {(control) => (
            <input
              {...control}
              aria-describedby={[asked ? sentenceId : null, control['aria-describedby']].filter(Boolean).join(' ')}
              ref={codeRef}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              spellCheck={false}
              className="w-full font-mono"
              value={code}
              readOnly={busy !== null}
              onChange={(event) => {
                setCode(digitsOf(event.target.value))
                setCodeIncomplete(false)
              }}
            />
          )}
        </Field>
      )}

      {/* Always here, so that what is put in it is announced. */}
      <div role="status">{sentAgain && <p className="text-sm">{t.sentAgain}</p>}</div>
    </>
  )

  const actions = (
    <>
      {step === 'email' ? (
        <>
          <Button type="submit" variant="primary" className={BUTTON} busy={busy === 'send'} data-autofocus>
            {busy === 'send' ? t.sending : t.sendCode}
          </Button>
          <Button variant="ghost" disabled={busy !== null} onClick={() => goTo('code')}>
            {t.haveCode}
          </Button>
        </>
      ) : (
        <>
          <Button type="submit" variant="primary" className={BUTTON} busy={busy === 'verify'}>
            {busy === 'verify' ? t.signingIn : t.submit}
          </Button>
          <Button variant="ghost" busy={busy === 'send'} disabled={busy === 'verify'} onClick={sendCode}>
            {busy === 'send' ? t.sending : t.sendNew}
          </Button>
          {!inDialog && (
            <Button variant="ghost" disabled={busy !== null} onClick={() => goTo('email')}>
              {t.otherAddress}
            </Button>
          )}
        </>
      )}
    </>
  )

  return (
    <form method="post" noValidate onSubmit={submit} className={inDialog ? undefined : 'flex flex-col gap-4'}>
      {inDialog ? (
        <>
          <div className="dialog-scroll-body">
            <div className="flex flex-col gap-4 py-1">{content}</div>
          </div>
          <div className={`dialog-footer ${ACTIONS}`}>{actions}</div>
        </>
      ) : (
        <>
          {content}
          <div className={ACTIONS}>{actions}</div>
        </>
      )}
    </form>
  )
}

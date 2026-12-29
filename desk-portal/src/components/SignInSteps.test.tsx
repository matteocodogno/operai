// @vitest-environment jsdom
/**
 * The two steps of sign-in (design § S1, S2), in what a guest notices between one state and the next: no message
 * before there is something to say, nothing changeable while it is being sent, the step's own field in focus, and
 * each refusal told as what it is. pages/SignInPage.test.tsx holds the journey (AC-3.1 to AC-3.5).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, deferred, fakeApi, me, problem, renderPortal, reply, signedOut } from '../test-support/portal'

const t = catalogs.en.signIn
const states = catalogs.en.states
const EMAIL = 'ann@client.example'

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const signedOutApi = (routes: Parameters<typeof fakeApi>[0] = {}) =>
  fakeApi({ 'GET /me': signedOut, 'POST /sign-in/code': reply(202, { sent: true }), ...routes })

const emailBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: t.email })
const codeBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: t.code })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const busy = (name: string) => button(name).getAttribute('aria-busy')

async function open() {
  const page = renderPortal('/sign-in')
  await screen.findByRole('heading', { level: 1, name: t.title })
  return page
}

async function toCodeStep() {
  const page = await open()
  await page.user.type(emailBox(), EMAIL)
  await page.user.click(button(t.sendCode))
  await screen.findByRole('textbox', { name: t.code })
  return page
}

/** No sentence, error or line of any attempt is on screen. */
function expectNoMessage() {
  for (const text of [t.emailInvalid, t.codeIncomplete, t.refused, t.sentAgain, t.requestFailed, t.noCookie]) {
    expect(screen.queryByText(text)).toBeNull()
  }
}

describe('before anything was tried', () => {
  it('shows the email step with no message and no button at work', async () => {
    signedOutApi()
    const { user } = await open()
    expectNoMessage()
    expect([busy(t.sendCode), button(t.haveCode).disabled]).toEqual([null, false])
    await user.type(emailBox(), 'ann')
    expectNoMessage()
  })

  it('shows the code step after asking with no message, no address box and no button at work', async () => {
    signedOutApi()
    const { user } = await toCodeStep()
    expectNoMessage()
    expect(screen.queryByText(t.intro)).toBeNull()
    expect(screen.queryByRole('textbox', { name: t.email })).toBeNull()
    expect([busy(t.submit), busy(t.sendNew)]).toEqual([null, null])
    expect([button(t.sendNew).disabled, button(t.otherAddress).disabled]).toEqual([false, false])
    await user.type(codeBox(), '1')
    expectNoMessage()
  })

  it('says nothing of a code sent to someone who says they already have one', async () => {
    signedOutApi()
    const { user } = await open()
    expect(screen.queryByText(/we have sent it a code/)).toBeNull()
    await user.click(button(t.haveCode))
    expect(codeBox()).toBeTruthy()
    expect(screen.queryByText(/we have sent it a code/)).toBeNull()
  })
})

describe('changing step', () => {
  it('goes back to the whole of the email step, with its own buttons', async () => {
    signedOutApi()
    const { user } = await toCodeStep()
    await user.click(button(t.otherAddress))
    expect([button(t.sendCode).type, button(t.haveCode).disabled]).toEqual(['submit', false])
    expect(screen.queryByRole('button', { name: t.submit })).toBeNull()
    expect(screen.getByText(t.intro)).toBeTruthy()
  })

  it('leaves the message of one step behind', async () => {
    signedOutApi()
    const { user } = await open()
    await user.click(button(t.sendCode))
    expect(screen.getByText(t.emailInvalid)).toBeTruthy()
    await user.click(button(t.haveCode))
    expectNoMessage()
  })

  it('leaves a failed attempt behind, and the address is not said to be wrong', async () => {
    signedOutApi({ 'POST /sign-in/verify': new TypeError('offline') })
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    await screen.findByText(t.requestFailed)
    await user.click(button(t.otherAddress))
    expectNoMessage()
  })
})

describe('the address', () => {
  it('is sent without the spaces a mail app pastes around it, and keeps that form', async () => {
    const api = signedOutApi()
    const { user } = await open()
    await user.click(emailBox())
    await user.paste(`\u00a0${EMAIL}\u00a0`)
    await user.click(button(t.sendCode))
    await screen.findByRole('textbox', { name: t.code })
    expect(api.calls.at(-1)?.body).toEqual({ email: EMAIL })
    await user.click(button(t.otherAddress))
    expect(emailBox().value).toBe(EMAIL)
  })

  it.each([
    [254, 1],
    [255, 0],
  ])('of %i characters is sent %i times', async (length, sent) => {
    const api = signedOutApi()
    const { user } = await open()
    await user.click(emailBox())
    await user.paste(`${'a'.repeat(length - '@client.example'.length)}@client.example`)
    await user.click(button(t.sendCode))
    await act(async () => {})
    expect(api.count('POST /sign-in/code')).toBe(sent)
  })

  it.each(['x ann@client.example', 'ann@client.example x'])('with more around it (%j) is not sent', async (typed) => {
    const api = signedOutApi()
    const { user } = await open()
    await user.type(emailBox(), `${typed}{Enter}`)
    expect(screen.getByText(t.emailInvalid)).toBeTruthy()
    expect(api.count('POST /sign-in/code')).toBe(0)
  })

  it('that is not one is left as typed, to be completed', async () => {
    signedOutApi()
    const { user } = await open()
    await user.type(emailBox(), 'ann@client{Enter}')
    await screen.findByText(t.emailInvalid)
    await user.keyboard('.example')
    expect(emailBox().value).toBe('ann@client.example')
  })

  it('takes the focus when the server refuses it, from the button that was used', async () => {
    signedOutApi({ 'POST /sign-in/code': problem(400, 'validation_failed', {}, { field: 'email' }) })
    const { user } = await open()
    await user.type(emailBox(), EMAIL)
    await user.tab()
    expect(document.activeElement).toBe(button(t.sendCode))
    await user.keyboard('{Enter}')
    await screen.findByText(t.emailInvalid)
    expect(document.activeElement).toBe(emailBox())
  })
})

describe('the code', () => {
  it.each(['123456789', 'a12345678', '12345678a'])('of %j is not sent: it is not 8 digits', async (typed) => {
    const api = signedOutApi()
    const { user } = await toCodeStep()
    await user.type(codeBox(), `${typed}{Enter}`)
    expect(screen.getByText(t.codeIncomplete)).toBeTruthy()
    expect(api.count('POST /sign-in/verify')).toBe(0)
  })

  it('that is short is left as typed, to be completed', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user } = await toCodeStep()
    await user.type(codeBox(), '1234567{Enter}')
    await screen.findByText(t.codeIncomplete)
    await user.keyboard('8')
    expect(codeBox().value).toBe('12345678')
  })

  it('that is short takes away the banner of the try before', async () => {
    signedOutApi({ 'POST /sign-in/verify': new TypeError('offline') })
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    await screen.findByText(t.requestFailed)
    await user.type(codeBox(), '{Backspace}{Enter}')
    expect(screen.getByText(t.codeIncomplete)).toBeTruthy()
    expect(screen.queryByText(t.requestFailed)).toBeNull()
  })

  it('that the server does not take as a code gets the field error, and the focus', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(400, 'validation_failed', {}, { field: 'code' }) })
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678')
    await user.tab()
    expect(document.activeElement).toBe(button(t.submit))
    await user.keyboard('{Enter}')
    await screen.findByText(t.codeIncomplete)
    expect(document.activeElement).toBe(codeBox())
    expect(screen.queryByText(t.requestFailed)).toBeNull()
  })
})

describe('while a request is under way', () => {
  it('holds the address and both buttons of the email step', async () => {
    const answer = deferred()
    signedOutApi({ 'POST /sign-in/code': () => answer.promise })
    const { user } = await open()
    await user.type(emailBox(), `${EMAIL}{Enter}`)
    expect([emailBox().readOnly, busy(t.sending), button(t.haveCode).disabled]).toEqual([true, 'true', true])
    await act(async () => answer.resolve(new TypeError('offline')))
    expect([emailBox().readOnly, busy(t.sendCode), button(t.haveCode).disabled]).toEqual([false, null, false])
  })

  it('holds the code, says it is signing in, and lets neither other button be used', async () => {
    const answer = deferred()
    const api = signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    await screen.findByText(t.refused)

    api.routes['POST /sign-in/verify'] = () => answer.promise
    await user.click(button(t.submit))
    expect(screen.queryByText(t.refused)).toBeNull()
    expect([codeBox().readOnly, busy(t.signingIn)]).toEqual([true, 'true'])
    expect([button(t.sendNew).disabled, busy(t.sendNew), button(t.otherAddress).disabled]).toEqual([true, null, true])

    await act(async () => answer.resolve(new TypeError('offline')))
    expect([codeBox().readOnly, busy(t.submit)]).toEqual([false, null])
  })

  it('says a new code is being sent, on that button alone', async () => {
    const answer = deferred()
    const api = signedOutApi()
    const { user } = await toCodeStep()
    api.routes['POST /sign-in/code'] = () => answer.promise
    await user.click(button(t.sendNew))
    expect([busy(t.sending), busy(t.submit), button(t.otherAddress).disabled]).toEqual(['true', null, true])
    await act(async () => answer.resolve(reply(202, { sent: true })))
    expect(busy(t.sendNew)).toBeNull()
  })

  it('says it is signing in while the session is read again on Try again', async () => {
    const api = signedOutApi()
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = problem(500, 'internal')
      return reply(200, { desks: [ACME] })
    }
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    await screen.findByText(states.loadFailed)

    const answer = deferred()
    api.routes['GET /me'] = () => answer.promise
    await user.click(button(states.retry))
    expect(busy(t.signingIn)).toBe('true')
    await act(async () => answer.resolve(reply(200, me(ACME))))
    await screen.findByRole('heading', { level: 1, name: ACME.name })
  })

  it('says nothing of its own when a later read of the session overtook its own', async () => {
    const mine = deferred()
    const api = signedOutApi()
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = () => mine.promise
      return reply(200, { desks: [ACME] })
    }
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    await waitFor(() => expect(api.count('GET /me')).toBe(2))

    api.routes['GET /me'] = () => deferred().promise
    await act(async () => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await act(async () => mine.resolve(reply(200, me(ACME))))
    expect(screen.queryByText(states.loadFailed)).toBeNull()
    expect(screen.queryByText(t.noCookie)).toBeNull()
  })
})

describe('what an answer is taken to mean', () => {
  it('takes an accepted request for a code whose body cannot be read as accepted', async () => {
    signedOutApi({ 'POST /sign-in/code': reply(200) })
    await toCodeStep()
    expectNoMessage()
  })

  it('takes an accepted code whose answer cannot be read as accepted', async () => {
    const api = signedOutApi()
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = () => reply(200, me(ACME))
      return reply(200)
    }
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    await screen.findByRole('heading', { level: 1, name: ACME.name })
  })

  it('takes no answer that is not a success as accepted', async () => {
    signedOutApi({ 'POST /sign-in/code': reply(300) })
    const { user } = await open()
    await user.type(emailBox(), `${EMAIL}{Enter}`)
    expect(await screen.findByText(t.requestFailed)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: t.code })).toBeNull()
  })

  it.each([
    ['a 401 of something else than the sign-in', () => problem(401, 'unknown')],
    ['a server error that says sign_in_failed', () => problem(500, 'sign_in_failed')],
    ['a 503 from in front of the portal', () => problem(503, 'unknown')],
    ['a refused body that names no field', () => problem(400, 'validation_failed')],
  ])('tells %s as a request that did not work, not as a fault of the code', async (_name, answer) => {
    signedOutApi({ 'POST /sign-in/verify': answer })
    const { user } = await toCodeStep()
    await user.type(codeBox(), '12345678{Enter}')
    expect(await screen.findByText(t.requestFailed)).toBeTruthy()
    for (const text of [t.refused, t.unavailable, t.codeIncomplete, t.emailInvalid]) {
      expect(screen.queryByText(text)).toBeNull()
    }
  })

  it('tells a refused field of the code as the code’s, not the address’s', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(400, 'validation_failed', {}, { field: 'code' }) })
    const { user } = await open()
    await user.click(button(t.haveCode))
    await user.type(emailBox(), EMAIL)
    await user.type(codeBox(), '12345678{Enter}')
    expect(await screen.findByText(t.codeIncomplete)).toBeTruthy()
    expect(screen.queryByText(t.emailInvalid)).toBeNull()
  })
})

describe('the form', () => {
  it('never lets the browser submit it', async () => {
    signedOutApi()
    await open()
    // False: the submission was stopped.
    expect(fireEvent.submit(emailBox().form!)).toBe(false)
  })
})

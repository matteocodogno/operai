// @vitest-environment jsdom
/**
 * Sign-in, both steps (design S1 and S2; AC-3.1 to AC-3.5): the same words whatever the address, one refusal for
 * every failed code, and neither the address nor the code anywhere but on the page.
 */
import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, deferred, fakeApi, me, problem, renderPortal, reply, signedOut } from '../test-support/portal'

const t = catalogs.en.signIn
const EMAIL = 'ann@client.example'

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const signedOutApi = (routes: Parameters<typeof fakeApi>[0] = {}) =>
  fakeApi({ 'GET /me': signedOut, 'POST /sign-in/code': reply(202, { sent: true }), ...routes })

const emailBox = () => screen.findByRole<HTMLInputElement>('textbox', { name: t.email })
const codeBox = () => screen.findByRole<HTMLInputElement>('textbox', { name: t.code })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

async function open(address = '/sign-in') {
  const page = renderPortal(address)
  await screen.findByRole('heading', { level: 1, name: t.title })
  return page
}

async function toCodeStep(address?: string) {
  const page = await open(address)
  await page.user.type(await emailBox(), EMAIL)
  await page.user.click(button(t.sendCode))
  await codeBox()
  return page
}

describe('the email step', () => {
  it('says what happens and asks for the address, with no line about a session', async () => {
    signedOutApi()
    await open()
    expect(screen.getByText(t.intro)).toBeTruthy()
    const box = await emailBox()
    expect([box.type, box.autocomplete, box.getAttribute('aria-required')]).toEqual(['email', 'email', 'true'])
    expect(screen.queryByText(catalogs.en.session.ended)).toBeNull()
    expect(screen.queryByText(catalogs.en.session.signedOut)).toBeNull()
    expect(document.title).toBe(`${t.title} · Service desk WellD`)
  })

  it.each(['', 'ann', 'ann@client', 'a b@client.example'])(
    'sends nothing for %j and focuses the field',
    async (typed) => {
      const api = signedOutApi()
      const { user } = await open()
      const box = await emailBox()
      if (typed) await user.type(box, typed)
      await user.click(button(t.sendCode))
      expect(screen.getByText(t.emailInvalid)).toBeTruthy()
      expect(box.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(box)
      expect(api.count('POST /sign-in/code')).toBe(0)
    },
  )

  it('shows the field error when the server refuses the address', async () => {
    signedOutApi({ 'POST /sign-in/code': problem(400, 'validation_failed', {}, { field: 'email' }) })
    const { user } = await open()
    await user.type(await emailBox(), 'àn@client.example')
    await user.click(button(t.sendCode))
    expect(await screen.findByText(t.emailInvalid)).toBeTruthy()
    expect(document.activeElement).toBe(await emailBox())
  })

  it('goes to the code step with the same words for any address, and focuses the code (AC-3.1, AC-3.2)', async () => {
    const shown: string[] = []
    for (const address of ['listed@client.example', 'nobody@elsewhere.example']) {
      const api = signedOutApi()
      const { user, view } = await open()
      await user.type(await emailBox(), `  ${address} `)
      await user.click(button(t.sendCode))
      const box = await codeBox()
      expect(api.calls.at(-1)).toEqual({ request: 'POST /sign-in/code', body: { email: address } })
      expect(screen.getByText(t.sentTo(address))).toBeTruthy()
      expect(document.activeElement).toBe(box)
      shown.push(screen.getByRole('main').textContent.replace(address, '…'))
      view.unmount()
    }
    expect(shown[0]).toBe(shown[1])
  })

  it('never puts the address or the code in the address bar or in storage', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user, router } = await toCodeStep()
    await user.type(await codeBox(), '12345678')
    await user.click(button(t.submit))
    await screen.findByText(t.refused)
    expect(router.state.location.href).toBe('/sign-in')
    expect(JSON.stringify([window.localStorage, window.sessionStorage, router.history.location])).not.toMatch(
      /client\.example|12345678/,
    )
  })

  it('cannot be submitted natively: the form posts and its fields have no name', async () => {
    signedOutApi()
    await open()
    const box = await emailBox()
    expect(box.form?.method).toBe('post')
    expect(box.getAttribute('name')).toBeNull()
  })

  it('is busy while sending and sends once however often it is pressed', async () => {
    const answer = deferred()
    const api = signedOutApi({ 'POST /sign-in/code': () => answer.promise })
    const { user } = await open()
    await user.type(await emailBox(), `${EMAIL}{Enter}`)
    const busy = button(t.sending)
    expect(busy.getAttribute('aria-busy')).toBe('true')
    await user.click(busy)
    await user.type(await emailBox(), '{Enter}')
    expect(api.count('POST /sign-in/code')).toBe(1)
    answer.resolve(reply(202, { sent: true }))
    await codeBox()
  })

  it.each([
    ['no answer', new TypeError('offline')],
    ['a server error', problem(500, 'internal')],
    ['a refusal asking for a code never gives', problem(429, 'too_many_requests')],
  ])('keeps the address after %s and lets the button try again', async (_name, failure) => {
    const api = signedOutApi({ 'POST /sign-in/code': failure })
    const { user } = await open()
    await user.type(await emailBox(), EMAIL)
    await user.click(button(t.sendCode))
    expect((await screen.findByRole('alert')).textContent).toContain(t.requestFailed)
    expect((await emailBox()).value).toBe(EMAIL)
    api.routes['POST /sign-in/code'] = reply(202, { sent: true })
    await user.click(button(t.sendCode))
    await codeBox()
  })

  it('says sign-in is not available when the desk is not configured', async () => {
    signedOutApi({ 'POST /sign-in/code': problem(503, 'desk_unconfigured') })
    const { user } = await open()
    await user.type(await emailBox(), `${EMAIL}{Enter}`)
    expect(await screen.findByText(t.unavailable)).toBeTruthy()
  })

  it('opens the code step for a code already received, with the address editable', async () => {
    const api = signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user } = await open()
    await user.click(button(t.haveCode))
    const email = await emailBox()
    expect(document.activeElement).toBe(email)
    expect(screen.queryByText(t.sentTo(''))).toBeNull()

    await user.type(await codeBox(), '12345678')
    await user.click(button(t.submit))
    expect(screen.getByText(t.emailInvalid)).toBeTruthy()
    expect(api.count('POST /sign-in/verify')).toBe(0)

    await user.type(email, EMAIL)
    await user.click(button(t.submit))
    await screen.findByText(t.refused)
    expect(api.calls.at(-1)?.body).toEqual({ email: EMAIL, code: '12345678' })
  })
})

describe('the code step', () => {
  it('asks for one numeric code with its hint, described by the sentence', async () => {
    signedOutApi()
    await toCodeStep()
    const box = await codeBox()
    expect([box.inputMode, box.autocomplete, box.maxLength]).toEqual(['numeric', 'one-time-code', -1])
    const described = box.getAttribute('aria-describedby')!.split(' ')
    const text = described.map((id) => document.getElementById(id)?.textContent).join(' ')
    expect(text).toContain(t.sentTo(EMAIL))
    expect(text).toContain(t.codeHint)
  })

  it.each(['1234 5678', '1234-5678', ' 1234\u00a0–\u00a05678 '])('takes %j pasted as 8 digits', async (pasted) => {
    signedOutApi()
    const { user } = await toCodeStep()
    const box = await codeBox()
    await user.click(box)
    await user.paste(pasted)
    expect(box.value).toBe('12345678')
  })

  it('sends nothing for what is not 8 digits, and does not submit by itself', async () => {
    const api = signedOutApi()
    const { user } = await toCodeStep()
    const box = await codeBox()
    await user.type(box, '1234567')
    await user.click(button(t.submit))
    expect(screen.getByText(t.codeIncomplete)).toBeTruthy()
    expect(box.getAttribute('aria-invalid')).toBe('true')
    await user.type(box, '8')
    expect(api.count('POST /sign-in/verify')).toBe(0)
  })

  it('shows one refusal for a failed code and selects it (AC-3.3 to AC-3.5)', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user } = await toCodeStep()
    const box = await codeBox()
    await user.type(box, '12345678{Enter}')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(t.refused)
    expect(box.getAttribute('aria-describedby')).toContain(alert.id)
    expect(box.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(box)
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 8])
  })

  it.each([
    ['600', 10],
    ['61', 2],
    ['30', 1],
  ])('says how long to wait after %s seconds: %i minutes, the button still enabled', async (seconds, minutes) => {
    signedOutApi({ 'POST /sign-in/verify': problem(429, 'too_many_requests', { 'Retry-After': seconds }) })
    const { user } = await toCodeStep()
    await user.type(await codeBox(), '12345678{Enter}')
    expect(await screen.findByText(t.tooMany(minutes))).toBeTruthy()
    expect(button(t.submit).disabled).toBe(false)
  })

  it('says "a few minutes" when the server says no time', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(429, 'too_many_requests') })
    const { user } = await toCodeStep()
    await user.type(await codeBox(), '12345678{Enter}')
    expect(await screen.findByText(t.tooMany(null))).toBeTruthy()
  })

  it('keeps both fields when there is no answer', async () => {
    signedOutApi({ 'POST /sign-in/verify': new TypeError('offline') })
    const { user } = await toCodeStep()
    await user.type(await codeBox(), '12345678{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain(t.requestFailed)
    expect((await codeBox()).value).toBe('12345678')
    expect(screen.getByText(t.sentTo(EMAIL))).toBeTruthy()
  })

  it('says the same after asking again, whatever a limit did, and empties the code', async () => {
    const api = signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user } = await toCodeStep()
    await user.type(await codeBox(), '12345678{Enter}')
    await screen.findByText(t.refused)
    await user.click(button(t.sendNew))
    const status = await screen.findByText(t.sentAgain)
    expect(status.closest('[role="status"]')).toBeTruthy()
    expect(screen.queryByText(t.refused)).toBeNull()
    expect((await codeBox()).value).toBe('')
    expect(document.activeElement).toBe(await codeBox())
    expect(api.count('POST /sign-in/code')).toBe(2)
  })

  it('goes back to the email step with the address to correct', async () => {
    signedOutApi()
    const { user } = await toCodeStep()
    await user.click(button(t.otherAddress))
    expect((await emailBox()).value).toBe(EMAIL)
    expect(document.activeElement).toBe(await emailBox())
    expect(screen.queryByRole('textbox', { name: t.code })).toBeNull()
  })

  it('keeps what was typed and retranslates what is shown when the language changes', async () => {
    signedOutApi({ 'POST /sign-in/verify': problem(401, 'sign_in_failed') })
    const { user } = await toCodeStep()
    await user.type(await codeBox(), '12345678{Enter}')
    await screen.findByText(t.refused)
    await user.click(button('Italiano'))
    expect(screen.getByText(catalogs.it.signIn.refused)).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: catalogs.it.signIn.code }).value).toBe('12345678')
  })
})

describe('after the code', () => {
  const accepting = (next: () => Response) => {
    const api = signedOutApi()
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = next
      return reply(200, { desks: [ACME] })
    }
    return api
  }
  const enter = async (address?: string) => {
    const page = await toCodeStep(address)
    await page.user.type(await codeBox(), '12345678{Enter}')
    return page
  }

  it('opens the first desk and focuses its name', async () => {
    accepting(() => reply(200, me(ACME)))
    const { router } = await enter()
    const heading = await screen.findByRole('heading', { level: 1, name: ACME.name })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
  })

  it('goes to the page that was asked for', async () => {
    accepting(() => reply(200, me(ACME, { ...ACME, id: 'desk-2', name: 'Zeta' })))
    const { router } = await enter('/sign-in?next=%2Fd%2Fdesk-2')
    await screen.findByRole('heading', { level: 1, name: 'Zeta' })
    expect(router.state.location.pathname).toBe('/d/desk-2')
  })

  // Seen once in a real browser: the page, still mounted as the address changed under it, lost `next` and led to `/`.
  it('moves once, to the page asked for, though the page is still there as the address changes', async () => {
    accepting(() => reply(200, me(ACME, { ...ACME, id: 'desk-2', name: 'Zeta' })))
    const page = await toCodeStep('/sign-in?next=%2Fd%2Fdesk-2')
    const replace = vi.spyOn(page.router.history, 'replace')
    await page.user.type(await codeBox(), '12345678{Enter}')
    await screen.findByRole('heading', { level: 1, name: 'Zeta' })
    expect(replace.mock.calls.map((call) => call[0])).toEqual(['/d/desk-2'])
  })

  it.each(['//evil.test/x', 'https://evil.test/', '/sign-in'])('ignores next=%j', async (next) => {
    accepting(() => reply(200, me(ACME)))
    const { router } = await enter(`/sign-in?next=${encodeURIComponent(next)}`)
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
  })

  it('says the browser did not keep the session, and stays (no redirect loop)', async () => {
    const api = accepting(signedOut)
    const { router } = await enter()
    expect((await screen.findByRole('alert')).textContent).toContain(t.noCookie)
    expect(router.state.location.pathname).toBe('/sign-in')
    expect((await codeBox()).value).toBe('12345678')
    expect(api.count('GET /me')).toBe(2)
  })

  it('offers to read again when the session cannot be confirmed, without using the code twice', async () => {
    const api = accepting(() => problem(500, 'internal'))
    const { user } = await enter()
    await screen.findByText(catalogs.en.states.loadFailed)
    api.routes['GET /me'] = () => reply(200, me(ACME))
    await user.click(button(catalogs.en.states.retry))
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    expect(api.count('POST /sign-in/verify')).toBe(1)
  })

  it('shows the no-access page to a guest with no desk left', async () => {
    accepting(() => problem(403, 'no_desk'))
    await enter()
    expect(await screen.findByRole('heading', { level: 1, name: catalogs.en.desks.noAccess })).toBeTruthy()
  })
})

describe('arriving at /sign-in', () => {
  it('sends a signed-in guest straight to their desk', async () => {
    fakeApi({ 'GET /me': () => reply(200, me(ACME)) })
    const { router } = renderPortal('/sign-in')
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
  })

  it('shows no form while it does not know yet who is there', async () => {
    const answer = deferred()
    fakeApi({ 'GET /me': () => answer.promise })
    renderPortal('/sign-in')
    expect(await screen.findByText(catalogs.en.states.loading)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: t.sendCode })).toBeNull()
    answer.resolve(signedOut())
    await emailBox()
  })

  it('does not take a failed check for being signed out', async () => {
    const api = fakeApi({ 'GET /me': new TypeError('offline') })
    const { user } = renderPortal('/sign-in')
    await screen.findByText(catalogs.en.states.loadFailed)
    expect(screen.queryByRole('textbox')).toBeNull()
    api.routes['GET /me'] = signedOut
    await user.click(button(catalogs.en.states.retry))
    await emailBox()
  })
})

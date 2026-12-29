// @vitest-environment jsdom
/**
 * S8: the session ends over a form with something typed. The guest signs in again as the SAME address, over the form,
 * and nothing typed is lost.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { renderFormPage, SEND } from '../test-support/formPage'
import { deferred, fakeApi, problem, reply, signedIn, signedOut } from '../test-support/portal'

const t = catalogs.en
const EMAIL = 'ann@client.example'

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const titleBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' })
const dialog = () => screen.findByRole('dialog', { name: t.session.againTitle })

/** The form, filled in and sent, and answered with the end of the session. */
async function endedOverForm() {
  const api = fakeApi({
    'GET /me': signedIn(),
    [SEND]: problem(401, 'sign_in_required'),
    'POST /sign-in/code': reply(202, { sent: true }),
  })
  api.routes['POST /sign-in/verify'] = () => {
    api.routes['GET /me'] = signedIn()
    api.routes[SEND] = reply(201, {})
    return reply(200, { desks: [] })
  }
  const page = renderFormPage()
  await screen.findByRole('textbox', { name: 'Title' })
  await page.user.type(titleBox(), 'A long description of what broke')
  await page.user.click(button('Send ticket'))
  await dialog()
  return { api, ...page }
}

async function signInAgain(user: Awaited<ReturnType<typeof endedOverForm>>['user']) {
  await user.click(button(t.signIn.sendCode))
  await user.type(await screen.findByRole('textbox', { name: t.signIn.code }), '12345678{Enter}')
}

describe('signing in again over a form', () => {
  it('keeps the form and asks for the same address, read-only, starting with Send code', async () => {
    const { router, api } = await endedOverForm()
    const box = within(await dialog()).getByRole<HTMLInputElement>('textbox', { name: t.signIn.email })
    expect([box.value, box.readOnly]).toEqual([EMAIL, true])
    expect(document.activeElement).toBe(button(t.signIn.sendCode))
    expect(titleBox().value).toBe('A long description of what broke')
    expect(router.state.location.pathname).toBe('/form')
    expect(document.querySelectorAll('form form')).toHaveLength(0)
    expect(api.count('POST /sign-in/code')).toBe(0)
  })

  it('closes after the code and gives the focus back to the button that sent', async () => {
    const { user, api } = await endedOverForm()
    await signInAgain(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.calls.find((call) => call.request === 'POST /sign-in/code')?.body).toEqual({ email: EMAIL })
    expect(document.activeElement).toBe(button('Send ticket'))
    expect(titleBox().value).toBe('A long description of what broke')
    // The guest presses it again themselves: nothing is sent for them.
    expect(api.count(SEND)).toBe(1)
    await user.click(button('Send ticket'))
    expect(api.count(SEND)).toBe(2)
  })

  it('leaves a way back in after being closed, and keeps what was typed', async () => {
    const { user } = await endedOverForm()
    await user.click(button(t.session.close))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText(t.session.notSignedIn)).toBeTruthy()
    expect(titleBox().value).toBe('A long description of what broke')

    await user.click(button(t.session.signInAgain))
    await dialog()
    await signInAgain(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText(t.session.notSignedIn)).toBeNull()
    expect(document.activeElement).toBe(button('Send ticket'))
  })

  it('gives the focus back to the sender every time it is closed, not only the first', async () => {
    const { user } = await endedOverForm()
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(button('Send ticket'))
    // The second opener is the warning's own button, which is gone while the dialog is open.
    await user.click(button(t.session.signInAgain))
    await dialog()
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(button('Send ticket'))
  })

  it('cannot be closed while the code is being checked', async () => {
    const { user, api } = await endedOverForm()
    const answer = deferred()
    api.routes['POST /sign-in/verify'] = () => answer.promise
    await signInAgain(user)
    await user.keyboard('{Escape}')
    expect(button(t.session.close).disabled).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeNull()
    await act(async () => answer.resolve(problem(401, 'sign_in_failed')))
    expect(await screen.findByText(t.signIn.refused)).toBeTruthy()
  })

  it('says the browser did not keep the session, inside the dialog', async () => {
    const { user, api } = await endedOverForm()
    api.routes['POST /sign-in/verify'] = reply(200, { desks: [] })
    api.routes['GET /me'] = signedOut
    await signInAgain(user)
    expect(await within(await dialog()).findByText(t.signIn.noCookie)).toBeTruthy()
    expect(titleBox().value).toBe('A long description of what broke')
  })

  it('shows the no-access page when no desk is left (R-N8)', async () => {
    const { user, api } = await endedOverForm()
    api.routes['POST /sign-in/verify'] = reply(200, { desks: [] })
    api.routes['GET /me'] = problem(403, 'no_desk')
    await signInAgain(user)
    await screen.findByRole('heading', { level: 1, name: t.desks.noAccess })
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('gives up the form for sign-in when the guest leaves it', async () => {
    const { user, router } = await endedOverForm()
    await user.click(button(t.session.close))
    await act(() => router.navigate({ to: '/other' as never }))
    await screen.findByRole('heading', { level: 1, name: t.signIn.title })
    expect(router.state.location.search).toEqual({ next: '/other' })
    expect(screen.getByText(t.session.ended)).toBeTruthy()
  })

  it('ignores a late 401 of a request made before signing in again', async () => {
    const { user, api } = await endedOverForm()
    await user.click(button(t.session.close))
    // A request of the ended session is still on its way while the guest signs in again.
    const slow = deferred()
    api.routes[SEND] = () => slow.promise
    await user.click(button(t.session.signInAgain))
    await user.click(button('Send ticket'))
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = signedIn()
      return reply(200, { desks: [] })
    }
    await signInAgain(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await act(async () => slow.resolve(problem(401, 'sign_in_required')))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(t.session.notSignedIn)).toBeNull()
  })

  it('leaves /sign-in showing its form when the guest goes there from an ended form', async () => {
    const { user, router } = await endedOverForm()
    await user.click(button(t.session.close))
    await act(() => router.navigate({ to: '/sign-in' }))
    await screen.findByRole('textbox', { name: t.signIn.email })
    expect(router.state.location.pathname).toBe('/sign-in')
  })

  it('starts on the code field for a code already received', async () => {
    const { user } = await endedOverForm()
    await user.click(button(t.signIn.haveCode))
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: t.signIn.code }))
  })

  it('can be closed again once the code has been sent', async () => {
    const { user } = await endedOverForm()
    expect(button(t.session.close).disabled).toBe(false)
    await user.click(button(t.signIn.sendCode))
    await screen.findByRole('textbox', { name: t.signIn.code })
    expect(button(t.session.close).disabled).toBe(false)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is not closed by a click beside it, which would cost what was typed into it', async () => {
    const { user } = await endedOverForm()
    await user.click(screen.getByTestId('dialog-backdrop'))
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })

  it('closes though nothing had the focus when the session ended', async () => {
    const answer = deferred()
    const api = fakeApi({ 'GET /me': signedIn(), [SEND]: () => answer.promise })
    const { user } = renderFormPage()
    await screen.findByRole('textbox', { name: 'Title' })
    await user.type(titleBox(), 'Broken')
    await user.click(button('Send ticket'))
    act(() => (document.activeElement as HTMLElement).blur())
    await act(async () => answer.resolve(problem(401, 'sign_in_required')))
    await user.click(within(await dialog()).getByRole('button', { name: t.session.close }))
    expect(screen.getByText(t.session.notSignedIn)).toBeTruthy()
    expect(titleBox().value).toBe('Broken')
    expect(api.count(SEND)).toBe(1)
  })

  it('is not offered over a form with nothing typed', async () => {
    fakeApi({ 'GET /me': signedIn(), [SEND]: problem(401, 'sign_in_required') })
    const { user } = renderFormPage()
    await screen.findByRole('textbox', { name: 'Title' })
    await user.click(button('Send ticket'))
    await screen.findByRole('heading', { level: 1, name: t.signIn.title })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

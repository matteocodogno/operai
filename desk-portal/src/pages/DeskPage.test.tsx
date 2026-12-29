// @vitest-environment jsdom
/**
 * The desks of a signed-in guest (AC-3.6 to AC-3.8): the desk menu, the gate in front of every page, a desk that
 * closes to the guest during the session (R-N8), signing out, and a page restored by the browser's Back cache.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { renderFormPage, SEND } from '../test-support/formPage'
import {
  ACME,
  BETA,
  deferred,
  fakeApi,
  frameHeader,
  headerTitle,
  me,
  problem,
  renderPortal,
  reply,
  signedIn,
  signedOut,
} from '../test-support/portal'

const t = catalogs.en
const EMAIL = 'ann@client.example'

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const title = (name: string) => screen.findByRole('heading', { level: 1, name })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const signInTitle = () => title(t.signIn.title)
const restore = (persisted: boolean) =>
  act(async () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
  })

describe('the gate', () => {
  it('sends a first visit to sign-in with the path kept and no line about a session', async () => {
    fakeApi({ 'GET /me': signedOut })
    const { router } = renderPortal(`/d/${ACME.id}?state=done`)
    await signInTitle()
    expect(router.state.location.search).toEqual({ next: `/d/${ACME.id}?state=done` })
    expect(screen.queryByText(t.session.ended)).toBeNull()
    expect(screen.queryByRole('button', { name: t.frame.signOut })).toBeNull()
  })

  it('keeps no next for the first page', async () => {
    fakeApi({ 'GET /me': signedOut })
    const { router } = renderPortal('/')
    await signInTitle()
    expect(router.state.location.href).toBe('/sign-in')
  })

  it('shows a warning and no sign-in when /me fails, and reads again', async () => {
    const api = fakeApi({ 'GET /me': problem(502, 'bad_gateway') })
    const { router, user } = renderPortal(`/d/${ACME.id}`)
    await screen.findByText(t.states.loadFailed)
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
    api.routes['GET /me'] = signedIn()
    await user.click(button(t.states.retry))
    await title(ACME.name)
  })

  it('goes from / to the first desk by name, naming it in the heading and no name in the tab', async () => {
    fakeApi({ 'GET /me': signedIn(ACME, BETA) })
    const { router } = renderPortal('/')
    await title(ACME.name)
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
    expect(document.title).toBe('Tickets · Service desk WellD')
  })

  it('shows the signed-in address, in full, and Sign out', async () => {
    fakeApi({ 'GET /me': signedIn() })
    renderPortal('/')
    await title(ACME.name)
    const header = frameHeader()
    expect(within(header).getByText(EMAIL).title).toBe(EMAIL)
    expect(within(header).getByRole('button', { name: t.frame.signOut })).toBeTruthy()
  })
})

describe('the desk menu (AC-3.8)', () => {
  it('is absent with one desk', async () => {
    fakeApi({ 'GET /me': signedIn() })
    renderPortal('/')
    await title(ACME.name)
    expect(screen.queryByRole('button', { name: /desk, current/ })).toBeNull()
  })

  it('names the current desk, marks it, and switches without signing in again', async () => {
    const api = fakeApi({ 'GET /me': signedIn(ACME, BETA) })
    const { user, router } = renderPortal('/')
    await title(ACME.name)
    await user.click(button(t.frame.changeDeskCurrent(ACME.name)))
    const items = screen.getAllByRole('menuitem')
    expect(items.map((item) => [item.textContent, item.getAttribute('aria-current')])).toEqual([
      [ACME.name, 'page'],
      [BETA.name, null],
    ])
    const before = api.count('GET /me')
    await user.click(items[1]!)

    const heading = await title(BETA.name)
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(router.state.location.pathname).toBe(`/d/${BETA.id}`)
    expect(button(t.frame.changeDeskCurrent(BETA.name))).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
    // Each entry to a desk reads /me again.
    expect(api.count('GET /me')).toBe(before + 1)
  })
})

describe('a desk that is not the guest’s', () => {
  it('says so, and leads to their desks', async () => {
    fakeApi({ 'GET /me': signedIn() })
    const { user, router } = renderPortal('/d/unknown')
    const heading = await title(t.desks.unavailable)
    await waitFor(() => expect(document.activeElement).toBe(heading))
    await user.click(screen.getByRole('link', { name: t.states.goToDesks }))
    await title(ACME.name)
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
  })

  it('is what an open desk turns into when the next read no longer lists it (AC-2.6)', async () => {
    const api = fakeApi({ 'GET /me': signedIn(ACME, BETA) })
    const { user } = renderPortal(`/d/${BETA.id}`)
    await title(BETA.name)
    api.routes['GET /me'] = signedIn(BETA)
    await user.click(button(t.frame.changeDeskCurrent(BETA.name)))
    await user.click(screen.getByRole('menuitem', { name: ACME.name }))
    await title(t.desks.unavailable)
    expect(screen.queryByRole('heading', { name: ACME.name })).toBeNull()
  })
})

describe('an address that does not exist', () => {
  it('leads back to the desk with its heading focused', async () => {
    fakeApi({ 'GET /me': signedIn() })
    const { user, router } = renderPortal('/')
    await title(ACME.name)
    await act(() => router.navigate({ to: '/nowhere' as never }))
    await title(t.states.notFound)
    await user.click(screen.getByRole('link', { name: t.states.goToDesks }))
    const heading = await title(ACME.name)
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })
})

describe('a request that a page makes', () => {
  const open = async (failure: Response) => {
    const api = fakeApi({ 'GET /me': signedIn(ACME, BETA), [SEND]: failure })
    const page = renderFormPage()
    await screen.findByRole('textbox', { name: 'Title' })
    return { api, ...page }
  }
  const send = async (user: Awaited<ReturnType<typeof open>>['user']) => user.click(button('Send ticket'))

  it('answered 401 on a page with nothing typed leads to sign-in, saying the session ended (AC-3.6)', async () => {
    const { user, router } = await open(problem(401, 'sign_in_required'))
    await send(user)
    await signInTitle()
    expect(screen.getByText(t.session.ended)).toBeTruthy()
    expect(router.state.location.search).toEqual({ next: '/form' })
    expect(screen.queryByText(EMAIL)).toBeNull()
  })

  it('answered desk_not_found reads /me again: no desk left is the no-access page (R-N8)', async () => {
    const { user, api } = await open(problem(404, 'desk_not_found'))
    api.routes['GET /me'] = problem(403, 'no_desk')
    await send(user)
    await title(t.desks.noAccess)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('answered desk_not_found keeps the page and offers to retry when /me cannot be read (R-N8)', async () => {
    const { user, api } = await open(problem(404, 'desk_not_found'))
    api.routes['GET /me'] = new TypeError('offline')
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'kept')
    await send(user)
    await screen.findByText(t.states.loadFailed)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' }).value).toBe('kept')
    api.routes['GET /me'] = signedIn(ACME, BETA)
    await user.click(button(t.states.retry))
    await waitFor(() => expect(screen.queryByText(t.states.loadFailed)).toBeNull())
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' }).value).toBe('kept')
  })

  it('answered no_desk shows the no-access page', async () => {
    const { user } = await open(problem(403, 'no_desk'))
    await send(user)
    await title(t.desks.noAccess)
  })

  it.each([[problem(403, 'owner_only')], [problem(404, 'ticket_not_found')], [problem(409, 'project_not_open')]])(
    'leaves the session alone for any other refusal (%#)',
    async (failure) => {
      const { user, api } = await open(failure)
      await send(user)
      await screen.findByRole('textbox', { name: 'Title' })
      expect(api.count('GET /me')).toBe(1)
    },
  )

  it('answered 401 after the guest signed out changes nothing', async () => {
    const answer = deferred()
    const api = fakeApi({
      'GET /me': signedIn(),
      [SEND]: () => answer.promise,
      'POST /sign-out': reply(204),
    })
    const { user } = renderFormPage()
    await screen.findByRole('textbox', { name: 'Title' })
    await user.click(button('Send ticket'))
    await user.click(button(t.frame.signOut))
    await signInTitle()
    await act(async () => answer.resolve(problem(401, 'sign_in_required')))
    expect(screen.getByText(t.session.signedOut)).toBeTruthy()
    expect(screen.queryByText(t.session.ended)).toBeNull()
    expect(api.count('POST /sign-out')).toBe(1)
  })
})

describe('signing out (AC-3.7)', () => {
  const open = async (answer: Response | (() => Promise<Response>)) => {
    const api = fakeApi({ 'GET /me': signedIn(ACME, BETA), 'POST /sign-out': answer })
    const page = renderPortal(`/d/${BETA.id}`)
    await title(BETA.name)
    return { api, ...page }
  }

  it('clears the pages and says so, carrying no path over', async () => {
    const { user, router, api } = await open(reply(204))
    await user.click(button(t.frame.signOut))
    const heading = await signInTitle()
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByText(t.session.signedOut)).toBeTruthy()
    expect(router.state.location.href).toBe('/sign-in')
    expect(document.body.textContent).not.toContain(EMAIL)
    expect(document.body.textContent).not.toContain(BETA.name)

    // Back, on a shared computer: nothing of the guest, and no path for whoever signs in next.
    await act(async () => router.history.replace(`/d/${BETA.id}`))
    await signInTitle()
    expect(router.state.location.href).toBe('/sign-in')
    expect(api.count('POST /sign-out')).toBe(1)
  })

  it('is busy while it runs', async () => {
    const answer = deferred()
    const { user, api } = await open(() => answer.promise as Promise<Response>)
    await user.click(button(t.frame.signOut))
    const busy = button(t.frame.signingOut)
    expect(busy.getAttribute('aria-busy')).toBe('true')
    await user.click(busy)
    expect(api.count('POST /sign-out')).toBe(1)
    await act(async () => answer.resolve(reply(204)))
    await signInTitle()
  })

  it.each([
    ['no answer', new TypeError('offline') as unknown as Response],
    ['a server error', problem(500, 'internal')],
  ])('says the guest is still signed in after %s, and can be tried again', async (_name, failure) => {
    const api = fakeApi({ 'GET /me': signedIn(), 'POST /sign-out': failure })
    const { user, router } = renderPortal('/')
    await title(ACME.name)
    await user.click(button(t.frame.signOut))
    expect((await screen.findByRole('alert')).textContent).toContain(t.frame.signOutFailed)
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)
    expect(screen.getByText(EMAIL)).toBeTruthy()
    api.routes['POST /sign-out'] = reply(204)
    await user.click(button(t.states.retry))
    await signInTitle()
  })
})

describe('answers that come late', () => {
  it('a read of /me still under way at sign-out does not bring the guest back', async () => {
    const api = fakeApi({ 'GET /me': signedIn(ACME, BETA), 'POST /sign-out': reply(204) })
    const { user, router } = renderPortal('/')
    await title(ACME.name)
    const slow = deferred()
    api.routes['GET /me'] = () => slow.promise
    await user.click(button(t.frame.changeDeskCurrent(ACME.name)))
    await user.click(screen.getByRole('menuitem', { name: BETA.name }))
    await user.click(button(t.frame.signOut))
    await signInTitle()

    await act(async () => slow.resolve(reply(200, me(ACME, BETA))))
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(screen.queryByText(EMAIL)).toBeNull()
  })
})

describe('a page restored by the Back cache', () => {
  const open = async () => {
    const api = fakeApi({ 'GET /me': signedIn() })
    const page = renderPortal('/')
    const heading = await title(ACME.name)
    return { api, heading, ...page }
  }

  it('shows nothing until /me has answered, then the page again', async () => {
    const { api, heading } = await open()
    const answer = deferred()
    api.routes['GET /me'] = () => answer.promise
    await restore(true)
    expect(heading.closest('[hidden]')).not.toBeNull()
    expect(screen.queryByText(EMAIL)).toBeNull()
    await act(async () => answer.resolve(reply(200, me(ACME))))
    expect(heading.closest('[hidden]')).toBeNull()
    expect(screen.getByText(EMAIL)).toBeTruthy()
  })

  it('leads to sign-in when the session ended while it was away', async () => {
    const { api } = await open()
    api.routes['GET /me'] = signedOut
    await restore(true)
    await signInTitle()
    expect(screen.queryByText(ACME.name)).toBeNull()
  })

  it('stays hidden when /me cannot be read', async () => {
    const { api, heading, user } = await open()
    api.routes['GET /me'] = new TypeError('offline')
    await restore(true)
    await screen.findByText(t.states.loadFailed)
    expect(heading.closest('[hidden]')).not.toBeNull()
    expect(screen.queryByText(EMAIL)).toBeNull()
    api.routes['GET /me'] = signedIn()
    await user.click(button(t.states.retry))
    await waitFor(() => expect(heading.closest('[hidden]')).toBeNull())
  })

  it('reads nothing on an ordinary page show', async () => {
    const { api } = await open()
    const before = api.count('GET /me')
    await restore(false)
    expect(api.count('GET /me')).toBe(before)
  })
})

describe('a title changed while the guest is here (AC-10.10)', () => {
  const titled = (title: string) => signedIn({ ...ACME, title })

  it('is read with /me on entering the desk and on each change between Not done and Done', async () => {
    const api = fakeApi({ 'GET /me': titled('First') })
    const { user } = renderPortal(`/d/${ACME.id}`)
    await waitFor(() => expect(headerTitle()).toBe('First'))
    // The session's first read, and the one of entering the desk.
    await waitFor(() => expect(api.count('GET /me')).toBe(2))

    api.routes['GET /me'] = titled('Second')
    await user.click(screen.getByRole('link', { name: t.tickets.done }))
    await waitFor(() => expect(headerTitle()).toBe('Second'))
    expect(api.count('GET /me')).toBe(3)

    api.routes['GET /me'] = titled('Third')
    await user.click(screen.getByRole('link', { name: t.tickets.notDone }))
    await waitFor(() => expect(headerTitle()).toBe('Third'))
    expect(api.count('GET /me')).toBe(4)
    expect(document.title).toBe(`${t.desks.tabTitle} · Third`)

    // The tab already shown is not a change.
    await user.click(screen.getByRole('link', { name: t.tickets.notDone }))
    expect(api.count('GET /me')).toBe(4)
  })
})

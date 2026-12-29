// @vitest-environment jsdom
/** A desk's tickets (design § S4): AC-4.1, AC-4.2, AC-4.3, AC-5.9, AC-6.7, AC-6.8. */
import { screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, fakeApi, problem, renderPortal, reply, signedIn, signedOut } from '../test-support/portal'
import { summary } from '../test-support/tickets'

const t = catalogs.en.tickets
const states = catalogs.en.states
const LIST = `GET /desks/${ACME.id}/tickets`
const page = (items: ReturnType<typeof summary>[], nextCursor: string | null = null) =>
  reply(200, { items, nextCursor })

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const rows = async (label: string = t.notDone) => within(await screen.findByRole('list', { name: label }))
const tab = (name: string) => within(screen.getByRole('navigation', { name: t.heading })).getByRole('link', { name })

describe('the list', () => {
  it('asks for what is not done and names each row by title, state, date and owner', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: () => page([summary(), summary({ id: 'tk-2', title: 'Slow login', state: 'in_progress' })]),
    })
    renderPortal('/')
    const links = (await rows()).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual([`/d/${ACME.id}/t/tk-1`, `/d/${ACME.id}/t/tk-2`])
    expect(links[0]!.textContent).toContain('The export fails')
    expect(links[0]!.textContent).toContain('Open')
    expect(links[0]!.textContent).toContain('Opened 01.12.2026 by Bo Rossi')
    expect(links[1]!.textContent).toContain('In progress')
    expect(api.calls.find((call) => call.request === LIST)?.search).toBe('?state=open')
    expect(screen.getByRole('heading', { level: 2, name: t.heading })).toBeTruthy()
  })

  it.each([
    ['my own ticket', { kind: 'guest', name: 'Ann', email: 'Ann@Client.example' }, 'Opened 01.12.2026 by you'],
    ['a guest without a name', { kind: 'guest', name: null, email: 'bo@client.example' }, 'by bo@client.example'],
    ['a blank name', { kind: 'guest', name: '  ', email: 'bo@client.example' }, 'by bo@client.example'],
    ['an erased guest', { kind: 'former' }, 'Opened 01.12.2026 by a former guest'],
    ['an owner not found', { kind: 'unknown' }, 'Opened 01.12.2026 · Owner could not be read'],
    ['a shape never heard of', { kind: 'robot', name: 'Bo' }, 'Opened 01.12.2026 · Owner could not be read'],
    ['a guest with no address', { kind: 'guest', name: 'Bo' }, 'Opened 01.12.2026 · Owner could not be read'],
  ])('says who opened %s', async (_name, owner, sentence) => {
    fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([summary({ owner: owner as never })]) })
    renderPortal('/')
    expect((await rows()).getByRole('link').textContent).toContain(sentence)
  })

  it('shows a title written as markup as the words it is', async () => {
    const title = '<img src=https://evil.example/x onerror=alert(1)>'
    fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([summary({ title })]) })
    renderPortal('/')
    expect((await rows()).getByText(title)).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
  })

  it('lists the done ones apart, under their own address (AC-4.2)', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: (_body, url) =>
        page([summary(url.searchParams.get('state') === 'done' ? { title: 'Old one', state: 'done' } : {})]),
    })
    const { user, router } = renderPortal('/')
    await rows()
    expect(tab(t.notDone).getAttribute('aria-current')).toBe('page')
    expect(tab(t.done).getAttribute('aria-current')).toBeNull()

    await user.click(tab(t.done))

    const done = await rows(t.done)
    expect(done.getByRole('link').textContent).toContain('Old one')
    expect(done.getByRole('link').getAttribute('href')).toBe(`/d/${ACME.id}/t/tk-1?state=done`)
    expect(router.state.location.href).toBe(`/d/${ACME.id}?state=done`)
    expect(tab(t.done).getAttribute('aria-current')).toBe('page')
    expect(tab(t.notDone).getAttribute('aria-current')).toBeNull()
    expect(screen.queryByText('The export fails')).toBeNull()
    expect(api.calls.filter((call) => call.request === LIST).at(-1)?.search).toBe('?state=done')
  })

  it.each(['?state=open', '?state=bogus'])('reads %s as the list of what is not done', async (search) => {
    const api = fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([summary()]) })
    renderPortal(`/d/${ACME.id}${search}`)
    await rows()
    expect(api.calls.find((call) => call.request === LIST)?.search).toBe('?state=open')
    expect(tab(t.notDone).getAttribute('aria-current')).toBe('page')
    expect(tab(t.done).getAttribute('aria-current')).toBeNull()
  })

  it('reads again on every entry, so no earlier state is shown as current (AC-6.7, AC-6.8)', async () => {
    const api = fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([summary()]) })
    const { user } = renderPortal('/')
    await rows()
    api.routes[LIST] = () => page([summary({ state: 'done' })])
    await user.click(tab(t.done))
    await rows(t.done)
    api.routes[LIST] = () => page([])
    await user.click(tab(t.notDone))
    await screen.findByRole('heading', { name: t.emptyOpenTitle })
    expect(screen.queryByText('The export fails')).toBeNull()
  })
})

it('reads again when the page is brought back from the Back cache (AC-6.7)', async () => {
  const api = fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([summary()]) })
  renderPortal('/')
  await rows()
  api.routes[LIST] = () => page([summary({ title: 'As it is now' })])
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  await screen.findByText('As it is now')
  expect(screen.queryByText('The export fails')).toBeNull()
})

describe('new ticket (R-G2)', () => {
  const link = () => screen.queryByRole('link', { name: t.newTicket })

  it('is offered on a desk that takes tickets, the empty one included', async () => {
    fakeApi({ 'GET /me': signedIn() })
    const { user, router } = renderPortal('/')
    await screen.findByText(t.emptyOpenBody)
    expect(link()?.getAttribute('href')).toBe(`/d/${ACME.id}/new`)
    expect(screen.queryByText(t.closedDesk)).toBeNull()
    await user.click(link()!)
    await screen.findByRole('heading', { level: 2, name: t.newTicket })
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}/new`)
  })

  it('is absent on one that does not, which says so and stays readable (AC-5.9)', async () => {
    fakeApi({ 'GET /me': signedIn({ ...ACME, acceptsTickets: false }), [LIST]: () => page([summary()]) })
    renderPortal('/')
    await rows()
    expect(screen.getByText(t.closedDesk)).toBeTruthy()
    expect(link()).toBeNull()
  })

  it('is replaced by the same line on its own address', async () => {
    fakeApi({ 'GET /me': signedIn({ ...ACME, acceptsTickets: false }) })
    renderPortal(`/d/${ACME.id}/new`)
    await screen.findByText(t.closedDesk)
    expect(screen.getByRole('link', { name: t.back }).getAttribute('href')).toBe(`/d/${ACME.id}`)
  })
})

describe('what is not a list', () => {
  it('says it is loading, and neither empty nor failed', async () => {
    fakeApi({ 'GET /me': signedIn(), [LIST]: () => new Promise<Response>(() => {}) })
    renderPortal('/')
    await screen.findByText(t.loading)
    expect(screen.queryByRole('heading', { name: t.emptyOpenTitle })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('has its own words for no done ticket', async () => {
    fakeApi({ 'GET /me': signedIn() })
    renderPortal(`/d/${ACME.id}?state=done`)
    await screen.findByRole('heading', { name: t.emptyDoneTitle })
  })

  it.each([
    ['no answer', new TypeError('offline') as never, states.loadFailed],
    ['a server error', problem(500, 'internal'), states.loadFailed],
    ['an answer that is not a list', reply(200, {}), states.loadFailed],
    ['an answer with no items', reply(200, { nextCursor: null }), states.loadFailed],
    ['an answer with a broken ticket', reply(200, { items: [{ id: 'x' }], nextCursor: null }), states.loadFailed],
    ['a page that is not JSON', new Response('<html>', { status: 200 }), states.loadFailed],
    ['tickets_unavailable', problem(503, 'tickets_unavailable'), t.cannotShow],
    ['desk_unconfigured', problem(503, 'desk_unconfigured'), t.cannotShow],
  ])('after %s says so, never that the desk is empty, and reads again', async (_name, failure, sentence) => {
    const api = fakeApi({ 'GET /me': signedIn(), [LIST]: failure })
    const { user } = renderPortal('/')
    expect((await screen.findByRole('alert')).textContent).toContain(sentence)
    expect(screen.queryByRole('heading', { name: t.emptyOpenTitle })).toBeNull()
    api.routes[LIST] = () => page([summary()])
    await user.click(screen.getByRole('button', { name: states.retry }))
    await rows()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a session that ended leads to sign-in with the tab kept', async () => {
    const api = fakeApi({ 'GET /me': signedIn(), [LIST]: problem(401, 'sign_in_required') })
    const { router } = renderPortal(`/d/${ACME.id}?state=done`)
    api.routes['GET /me'] = signedOut
    await screen.findByRole('heading', { level: 1, name: catalogs.en.signIn.title })
    expect(router.state.location.search).toEqual({ next: `/d/${ACME.id}?state=done` })
  })

  it('a desk closed to the guest reads /me again and says it is not available (R-N8)', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: () => {
        api.routes['GET /me'] = signedIn({ ...ACME, id: 'desk-other' })
        return problem(404, 'desk_not_found')
      },
    })
    renderPortal(`/d/${ACME.id}`)
    await screen.findByRole('heading', { level: 1, name: catalogs.en.desks.unavailable })
  })

  it('asks nothing of a desk that is not the guest’s', async () => {
    const api = fakeApi({ 'GET /me': signedIn() })
    renderPortal('/d/desk-other')
    await screen.findByRole('heading', { level: 1, name: catalogs.en.desks.unavailable })
    expect(api.calls.filter((call) => call.request.includes('tickets'))).toEqual([])
  })
})

describe('load more', () => {
  const button = () => screen.queryByRole<HTMLButtonElement>('button', { name: t.loadMore })
  const first = () => page([summary()], 'c/2+')
  const second = () => page([summary(), summary({ id: 'tk-9', title: 'Older' })])

  it('appends the next page, announces how many came and keeps the focus in the list', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: (_body, url) => (url.searchParams.has('cursor') ? second() : first()),
    })
    const { user } = renderPortal('/')
    await rows()
    await user.click(button()!)
    const list = await rows()
    await waitFor(() => expect(list.getAllByRole('link')).toHaveLength(2))
    expect(api.calls.at(-1)?.search).toBe('?state=open&cursor=c%2F2%2B')
    // One was already there: one came.
    expect(screen.getByText(t.loadedMore(1))).toBeTruthy()
    // The button is gone with the last page: the focus goes to the first ticket it brought.
    expect(button()).toBeNull()
    expect(document.activeElement).toBe(list.getAllByRole('link')[1])
  })

  it('stays focused while there is more', async () => {
    let calls = 0
    fakeApi({
      'GET /me': signedIn(),
      [LIST]: () => page([summary({ id: `tk-${(calls += 1)}` })], `c${calls}`),
    })
    const { user } = renderPortal('/')
    await rows()
    await user.click(button()!)
    await screen.findByText(t.loadedMore(1))
    expect(document.activeElement).toBe(button())
  })

  it('keeps the rows when the next page fails, and tries it again', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: (_body, url) => (url.searchParams.has('cursor') ? problem(500, 'internal') : first()),
    })
    const { user } = renderPortal('/')
    await rows()
    await user.click(button()!)
    expect((await screen.findByRole('alert')).textContent).toContain(states.loadFailed)
    expect((await rows()).getAllByRole('link')).toHaveLength(1)
    api.routes[LIST] = () => second()
    await user.click(button()!)
    await waitFor(async () => expect((await rows()).getAllByRole('link')).toHaveLength(2))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('announces nothing before a page is asked for', async () => {
    fakeApi({ 'GET /me': signedIn(), [LIST]: () => first() })
    renderPortal('/')
    await rows()
    expect(within(screen.getByTestId('load-more')).getByRole('status').textContent).toBe('')
  })

  it('is busy while the next page is on its way, asks once, and says nothing of failure or of rows', async () => {
    let release!: (answer: Response) => void
    const late = new Promise<Response>((done) => (release = done))
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: (_body, url) => (url.searchParams.has('cursor') ? late : first()),
    })
    const { user } = renderPortal('/')
    await rows()
    await user.click(button()!)
    const busy = screen.getByRole('button', { name: t.loadingMore })
    expect(busy.getAttribute('aria-busy')).toBe('true')
    await user.click(busy)
    expect(api.count(LIST)).toBe(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(within(screen.getByTestId('load-more')).getByRole('status').textContent).toBe('')
    release(second())
    await screen.findByText(t.loadedMore(1))
  })

  it('says tickets cannot be shown when that is why the next page failed', async () => {
    fakeApi({
      'GET /me': signedIn(),
      [LIST]: (_body, url) => (url.searchParams.has('cursor') ? problem(503, 'tickets_unavailable') : first()),
    })
    const { user } = renderPortal('/')
    await rows()
    await user.click(button()!)
    expect((await screen.findByRole('alert')).textContent).toBe(t.cannotShow)
    expect(within(screen.getByTestId('load-more')).getByRole('status').textContent).toBe('')
  })

  it('does not call a page with nothing on it, but more to come, an empty desk', async () => {
    fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([], 'c2') })
    renderPortal('/')
    await screen.findByRole('button', { name: t.loadMore })
    expect(screen.queryByRole('heading', { name: t.emptyOpenTitle })).toBeNull()
  })

  it('adds nothing of one tab to the other when its page comes late', async () => {
    let release!: (answer: Response) => void
    const late = new Promise<Response>((done) => (release = done))
    fakeApi({
      'GET /me': signedIn(),
      [LIST]: (_body, url) =>
        url.searchParams.has('cursor') ? late : url.searchParams.get('state') === 'done' ? page([]) : first(),
    })
    const { user } = renderPortal('/')
    await rows()
    await user.click(button()!)
    await user.click(tab(t.done))
    await screen.findByRole('heading', { name: t.emptyDoneTitle })
    release(second())
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.queryByText('Older')).toBeNull()
  })
})

it('calls off the list the guest has left', async () => {
  fakeApi({
    'GET /me': signedIn(),
    [LIST]: (_body, url) => (url.searchParams.get('state') === 'done' ? page([]) : new Promise<Response>(() => {})),
  })
  const { user } = renderPortal('/')
  await screen.findByText(t.loading)
  const asked = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes('state=open'))!
  expect(asked[1]?.signal?.aborted).toBe(false)
  await user.click(tab(t.done))
  await screen.findByRole('heading', { name: t.emptyDoneTitle })
  expect(asked[1]?.signal?.aborted).toBe(true)
})

it('speaks Italian after the switch, without reading again', async () => {
  const api = fakeApi({ 'GET /me': signedIn(), [LIST]: () => page([summary({ state: 'in_progress' })]) })
  const { user } = renderPortal('/')
  await rows()
  const before = api.calls.length
  await user.click(screen.getByRole('button', { name: 'Italiano' }))
  const list = await rows(catalogs.it.tickets.notDone)
  expect(list.getByRole('link').textContent).toContain('In corso')
  expect(list.getByRole('link').textContent).toContain('Aperto il 01.12.2026 da Bo Rossi')
  expect(api.calls).toHaveLength(before)
})

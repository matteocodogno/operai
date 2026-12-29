// @vitest-environment jsdom
/** One ticket (design § S5): AC-4.3, AC-4.4, AC-4.5, AC-5.9, AC-6.7, AC-6.8. */
import { act, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDownload } from '../lib/download'
import type { Session } from '../lib/session'
import { uploadsKey, type UploadStore } from '../lib/uploads'
import { catalogs } from '../strings'
import { ACME, fakeApi, headerTitle, problem, renderPortal, reply, signedIn } from '../test-support/portal'
import { file, summary, ticket } from '../test-support/tickets'

vi.mock('../lib/download', async (actual) => ({
  ...(await actual<typeof import('../lib/download')>()),
  openDownload: vi.fn(),
}))

/** The page's own store of files on their way, so that a test can put a run in it. */
const stores = vi.hoisted(() => [] as unknown[])
vi.mock('../lib/uploads', async (actual) => {
  const real = await actual<typeof import('../lib/uploads')>()
  return {
    ...real,
    createUploadStore: () => {
      const store = real.createUploadStore()
      stores.push(store)
      return store
    },
  }
})

const t = catalogs.en.tickets
const states = catalogs.en.states
const TICKET = `GET /desks/${ACME.id}/tickets/tk-1`
const AT = `/d/${ACME.id}/t/tk-1`
const urlOf = (fileId: string) => `${TICKET}/files/${fileId}/url`
const LINK = 'https://bucket.example/o?sig=1'
const link = (url: string = LINK) => reply(200, { url, expiresAt: '2026-12-01T10:01:00.000Z' })

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
  vi.mocked(openDownload).mockClear()
})

const show = (body: unknown = ticket(), routes: Parameters<typeof fakeApi>[0] = {}, at = AT) => {
  const api = fakeApi({ 'GET /me': signedIn(), [TICKET]: () => reply(200, body), ...routes })
  return { api, ...renderPortal(at) }
}
const title = (name = 'The export fails') => screen.findByRole('heading', { level: 2, name })
/** The facts, as `term: value`. */
const facts = () =>
  [...document.querySelectorAll('dl > div')].map(
    (row) => `${row.querySelector('dt')!.textContent}: ${row.querySelector('dd')!.textContent}`,
  )

describe('what is shown (AC-4.3, AC-4.4)', () => {
  it('is title, state, who opened it and when, description and attachments, and no more', async () => {
    show({
      ...ticket({ state: 'in_progress', files: [file()] }),
      // Were the server to send them, the page has no place for them.
      assignee: 'Colleague Name',
      dueDate: '2027-01-01',
    })
    await title()
    expect(screen.getByText('In progress')).toBeTruthy()
    expect(facts()).toEqual(['Opened by: Bo Rossi', 'Opened on: 01.12.2026'])
    expect(screen.getByText('It stops at 80%.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download export.log' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Colleague Name|2027/)
    expect(screen.getByRole('heading', { level: 1, name: ACME.name })).toBeTruthy()
    expect(document.title).toBe('Ticket · Service desk WellD')
    // No control changes a ticket here (AC-5.8), and a file is not removed from this page.
    expect(screen.queryByRole('button', { name: /remove|edit|start|done/i })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it.each([
    ['me', { kind: 'guest', name: 'Ann', email: 'ann@client.example' }, 'You'],
    ['no name', { kind: 'guest', name: null, email: 'bo@client.example' }, 'bo@client.example'],
    ['erased', { kind: 'former' }, 'Former guest'],
    ['not found', { kind: 'unknown' }, 'Owner could not be read'],
  ])('names the owner: %s', async (_name, owner, value) => {
    show(ticket({ owner: owner as never }))
    await title()
    expect(facts()[0]).toBe(`Opened by: ${value}`)
  })

  it('says there is no description, and leaves the attachments out when there are none', async () => {
    show(ticket({ description: null }))
    await title()
    expect(screen.getByText(t.noDescription)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: t.attachments })).toBeNull()
  })

  // What an edit that empties the text saves (R-T4) is one empty paragraph.
  it.each([[[]], [[{ type: 'paragraph' }]]])('says so of a document with nothing in it (%#)', async (content) => {
    show(ticket({ description: { type: 'doc', content } as never }))
    await title()
    expect(screen.getByText(t.noDescription)).toBeTruthy()
  })

  it.each([
    [{ state: 'in_progress', mine: true }, t.why.started],
    [{ state: 'in_progress', mine: false }, t.why.started],
    [{ state: 'done', mine: true }, t.why.done],
    [{ state: 'open', mine: true }, t.why.closed],
    [{ state: 'open', mine: false }, t.why.onlyOwner],
  ] as const)('says why %o cannot be changed', async (over, sentence) => {
    show(ticket(over))
    await title()
    expect(screen.getByText(sentence)).toBeTruthy()
  })

  it('says nothing of that on a ticket that can be changed', async () => {
    show(ticket({ mine: true, editable: true }))
    await title()
    for (const sentence of Object.values(t.why)) expect(screen.queryByText(sentence)).toBeNull()
  })
})

describe('the description is only ever text and pictures of this ticket', () => {
  const doc = (...content: unknown[]) => ({ type: 'doc', content })

  it('writes markup as words, and makes no link', async () => {
    const words = '<script>alert(1)</script> https://evil.example'
    show(
      ticket({
        description: doc({
          type: 'paragraph',
          content: [{ type: 'text', text: words, marks: [{ type: 'link', attrs: { href: 'https://evil.example' } }] }],
        }) as never,
      }),
    )
    await title()
    expect(screen.getByText(words)).toBeTruthy()
    expect(document.querySelector('script')).toBeNull()
    expect(document.querySelector('[href*="evil"], [src*="evil"]')).toBeNull()
  })

  it('stands up to a document no editor writes', async () => {
    show(
      ticket({
        description: doc(
          { type: 'paragraph', content: [{ type: 'text', text: { a: 1 } }] },
          { type: 'bulletList', content: 'x' },
          { type: 'paragraph', content: [{ type: 'text', text: 'still here', marks: [{ type: 'constructor' }] }] },
        ) as never,
      }),
    )
    await title()
    expect(screen.getByText('still here')).toBeTruthy()
  })

  it('shows a stored picture from the link projects-api gives', async () => {
    const { api } = show(
      ticket({
        description: doc({ type: 'image', attrs: { fileId: 'img-1', alt: 'the screen' } }) as never,
        files: [file({ id: 'img-1', kind: 'image', name: 'screen.png', type: 'image/png' })],
      }),
      { [urlOf('img-1')]: () => link() },
    )
    const picture = await screen.findByRole('img', { name: 'the screen' })
    expect(picture.getAttribute('src')).toBe(LINK)
    expect(api.count(urlOf('img-1'))).toBe(1)
    // A picture is in the text, not also a file to download.
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull()
  })

  it.each(['../../tk-2/files/img-1', '..', 'never-arrived', 'file-log'])(
    'asks nothing for a picture that is not one of this ticket’s (%s)',
    async (fileId) => {
      const { api } = show(
        ticket({ description: doc({ type: 'image', attrs: { fileId, alt: null } }) as never, files: [file()] }),
      )
      await title()
      await screen.findByRole('img', { name: t.images.unavailable })
      expect(api.calls.filter((call) => call.request.endsWith('/url'))).toEqual([])
    },
  )

  it.each([
    ['a failure', () => problem(503, 'storage_unavailable')],
    ['an address that is no web address', () => link('javascript:alert(1)')],
    ['an answer without one', () => reply(200, {})],
  ])('shows the picture as not available after %s', async (_name, answer) => {
    show(
      ticket({
        description: doc({ type: 'image', attrs: { fileId: 'img-1', alt: null } }) as never,
        files: [file({ id: 'img-1', kind: 'image' })],
      }),
      { [urlOf('img-1')]: answer },
    )
    await screen.findByRole('img', { name: t.images.unavailable })
    expect(document.querySelector('img')).toBeNull()
  })
})

describe('downloading', () => {
  const press = async (user: ReturnType<typeof renderPortal>['user']) =>
    user.click(await screen.findByRole('button', { name: 'Download export.log' }))
  const withFile = (routes: Parameters<typeof fakeApi>[0]) => show(ticket({ files: [file()] }), routes)

  it('asks for the address on the click and opens it in this tab', async () => {
    const { api, user } = withFile({ [urlOf('file-log')]: () => link() })
    await title()
    expect(api.count(urlOf('file-log'))).toBe(0)
    await press(user)
    await waitFor(() => expect(openDownload).toHaveBeenCalledWith(LINK))
  })

  it.each([
    ['storage_unavailable', () => problem(503, 'storage_unavailable')],
    ['no answer', () => new TypeError('offline') as never],
    ['an address that is no web address', () => link('data:text/html,x')],
  ])('names the file after %s, and the ticket stays readable', async (_name, answer) => {
    const { user } = withFile({ [urlOf('file-log')]: answer })
    await press(user)
    expect((await screen.findByRole('alert')).textContent).toContain('export.log could not be downloaded.')
    expect(screen.getByText('It stops at 80%.')).toBeTruthy()
    expect(openDownload).not.toHaveBeenCalled()
  })

  it('says a file that is gone, and reads the ticket again', async () => {
    const { user, api } = withFile({
      [urlOf('file-log')]: () => {
        api.routes[TICKET] = () => reply(200, ticket())
        return problem(404, 'file_not_found')
      },
    })
    await press(user)
    await screen.findByText('export.log is no longer on this ticket.')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Download export.log' })).toBeNull())
    expect(api.count(TICKET)).toBe(2)
  })

  it('starts nothing once the guest has left the ticket', async () => {
    let release!: (answer: Response) => void
    const { user, api } = withFile({ [urlOf('file-log')]: () => new Promise<Response>((done) => (release = done)) })
    await press(user)
    await user.click(screen.getByRole('link', { name: t.back }))
    await screen.findByRole('heading', { level: 2, name: t.heading })
    release(link() as Response)
    await new Promise((done) => setTimeout(done, 20))
    expect(api.count(urlOf('file-log'))).toBe(1)
    expect(openDownload).not.toHaveBeenCalled()
  })

  it('reads the ticket again when the whole ticket is gone', async () => {
    const { user, api } = withFile({
      [urlOf('file-log')]: () => {
        api.routes[TICKET] = () => problem(404, 'ticket_not_found')
        return problem(404, 'ticket_not_found')
      },
    })
    await press(user)
    await screen.findByRole('heading', { name: t.notAvailable })
  })
})

describe('a ticket that is not there (AC-4.5, AC-6.8)', () => {
  it('has one panel, focused, with the way back', async () => {
    show(ticket(), { [TICKET]: problem(404, 'ticket_not_found') })
    const heading = await screen.findByRole('heading', { level: 2, name: t.notAvailable })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByRole('link', { name: t.back }).getAttribute('href')).toBe(`/d/${ACME.id}`)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the tab it was opened from on the way back', async () => {
    show(ticket(), { [TICKET]: problem(404, 'ticket_not_found') }, `${AT}?state=done`)
    await screen.findByRole('heading', { level: 2, name: t.notAvailable })
    expect(screen.getByRole('link', { name: t.back }).getAttribute('href')).toBe(`/d/${ACME.id}?state=done`)
  })

  // `.` would make the path of the list, and `..` of the desk.
  it.each(['%2E', '%2E%2E', 'a%2Fb', 'x'.repeat(65)])('asks nothing for an id of the shape %s', async (id) => {
    const api = fakeApi({ 'GET /me': signedIn() })
    renderPortal(`/d/${ACME.id}/t/${id}`)
    await waitFor(() => expect(document.body.textContent).toMatch(/not available|not found/))
    // `/me` and the default title are what every screen asks for.
    expect(api.calls.filter((call) => !['GET /me', 'GET /title'].includes(call.request))).toEqual([])
  })
})

describe('what is not a ticket', () => {
  it('says it is loading', async () => {
    show(ticket(), { [TICKET]: () => new Promise<Response>(() => {}) })
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    await screen.findByText(states.loading)
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
  })

  it.each([
    ['no answer', new TypeError('offline') as never, states.loadFailed],
    ['a server error', problem(500, 'internal'), states.loadFailed],
    ['another ticket than the one asked', reply(200, ticket({ id: 'tk-2' })), states.loadFailed],
    ['an answer without its files', reply(200, summary()), states.loadFailed],
    ['desk_unconfigured', problem(503, 'desk_unconfigured'), t.cannotShow],
    ['tickets_unavailable', problem(503, 'tickets_unavailable'), t.cannotShow],
  ])('after %s says so and reads again', async (_name, failure, sentence) => {
    const { api, user } = show(ticket(), { [TICKET]: failure })
    expect((await screen.findByRole('alert')).textContent).toContain(sentence)
    expect(screen.queryByRole('heading', { name: t.notAvailable })).toBeNull()
    api.routes[TICKET] = () => reply(200, ticket())
    await user.click(screen.getByRole('button', { name: states.retry }))
    await title()
  })
})

describe('moving between the list and a ticket', () => {
  const LIST = `GET /desks/${ACME.id}/tickets`

  it('focuses the title, and goes back to the tab it came from with the new state (AC-6.7)', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      [LIST]: () => reply(200, { items: [summary({ state: 'done' })], nextCursor: null }),
      [TICKET]: () => reply(200, ticket({ state: 'done' })),
    })
    const { user, router } = renderPortal(`/d/${ACME.id}?state=done`)
    await user.click(within(await screen.findByRole('list', { name: t.done })).getByRole('link'))
    const heading = await title()
    await waitFor(() => expect(document.activeElement).toBe(heading))
    const reads = api.count(LIST)
    await user.click(screen.getByRole('link', { name: t.back }))
    await screen.findByRole('list', { name: t.done })
    expect(router.state.location.href).toBe(`/d/${ACME.id}?state=done`)
    expect(api.count(LIST)).toBe(reads + 1)
    const desk = screen.getByRole('heading', { level: 1 })
    await waitFor(() => expect(document.activeElement).toBe(desk))
  })

  it('reads the ticket again at each entry, and /me with it', async () => {
    const { api, router } = show()
    await title()
    const before = api.count('GET /me')
    await router.navigate({ to: '/d/$deskId', params: { deskId: ACME.id }, search: {} })
    await screen.findByRole('heading', { level: 2, name: t.heading })
    api.routes[TICKET] = () => reply(200, ticket({ state: 'in_progress' }))
    await router.navigate({ to: '/d/$deskId/t/$ticketId', params: { deskId: ACME.id, ticketId: 'tk-1' }, search: {} })
    await screen.findByText('In progress')
    expect(api.count(TICKET)).toBe(2)
    expect(api.count('GET /me')).toBeGreaterThan(before)
  })
})

describe('a title changed while the guest is on a ticket (AC-10.10)', () => {
  it('is read with /me on pressing Edit, and the header follows', async () => {
    const { api, user } = show(ticket({ mine: true, editable: true }), {
      'GET /me': signedIn({ ...ACME, title: 'First' }),
    })
    await title()
    await waitFor(() => expect(headerTitle()).toBe('First'))
    await waitFor(() => expect(api.count('GET /me')).toBe(2))

    api.routes['GET /me'] = signedIn({ ...ACME, title: 'Second' })
    await user.click(screen.getByRole('button', { name: catalogs.en.editTicket.edit }))

    await waitFor(() => expect(headerTitle()).toBe('Second'))
    expect(api.count('GET /me')).toBe(3)
    expect(document.title).toBe(`${t.tabTitle} · Second`)
  })
})

describe('the page of one ticket, and the form over it', () => {
  const e = catalogs.en.editTicket
  const n = catalogs.en.newTicket
  const mine = (over = {}) => ticket({ mine: true, editable: true, ...over })
  const box = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' })

  /** An editable ticket whose title projects-api writes; `reads` answers each read after the write. */
  async function editing(reads?: () => Response | Promise<Response>) {
    let held = mine()
    let written = false
    const page = show(held, {
      [TICKET]: () => (written && reads ? reads() : reply(200, held)),
      [`PATCH /desks/${ACME.id}/tickets/tk-1`]: (body) => {
        written = true
        held = { ...held, ...(body as object) }
        return reply(200, held)
      },
    })
    await title()
    const save = async (text: string) => {
      await page.user.click(screen.getByRole('button', { name: e.edit }))
      await page.user.clear(box())
      await page.user.type(box(), text)
      await page.user.click(screen.getByRole('button', { name: e.save }))
    }
    return { ...page, save }
  }

  it('shows what was saved at once, before the ticket has been read again', async () => {
    const { save } = await editing(() => new Promise<Response>(() => {}))
    await save('Saved title')
    await title('Saved title')
  })

  it('says it was saved, and then no longer', async () => {
    const { save } = await editing()
    await save('Saved title')
    await screen.findByText(e.saved)
    await waitFor(() => expect(screen.queryByText(e.saved)).toBeNull(), { timeout: 8000 })
  }, 15_000)

  it('drops what was said of the last save when the form is opened again', async () => {
    const { save, user } = await editing()
    await save('Saved title')
    await screen.findByText(e.saved)
    await user.click(screen.getByRole('button', { name: e.edit }))
    await user.click(screen.getByRole('button', { name: n.cancel }))
    await title('Saved title')
    expect(screen.queryByText(e.saved)).toBeNull()
  })

  it('never stands on another ticket’s page', async () => {
    const other = `GET /desks/${ACME.id}/tickets/tk-2`
    const { user, router } = show(mine(), {
      [other]: () => reply(200, mine({ id: 'tk-2', title: 'Another one' })),
    })
    await title()
    await user.click(screen.getByRole('button', { name: e.edit }))
    expect(box().value).toBe('The export fails')
    await act(() =>
      router.navigate({ to: '/d/$deskId/t/$ticketId', params: { deskId: ACME.id, ticketId: 'tk-2' }, search: {} }),
    )
    await title('Another one')
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('calls off the read of a ticket the guest has left', async () => {
    const { user } = show(ticket(), { [TICKET]: () => new Promise<Response>(() => {}) })
    await screen.findByText(states.loading)
    const asked = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/tickets/tk-1'))!
    expect(asked[1]?.signal?.aborted).toBe(false)
    await user.click(screen.getByRole('link', { name: t.back }))
    await screen.findByRole('heading', { level: 2, name: t.heading })
    expect(asked[1]?.signal?.aborted).toBe(true)
  })
})

describe('Edit while a file of the send is on its way', () => {
  const e = catalogs.en.editTicket

  /** An editable ticket with one file whose link the test refuses when it chooses. */
  async function sending(answer: () => Response) {
    const page = show(ticket(), { [TICKET]: answer })
    await title()
    let fail!: (error: Error) => void
    const request = (() => new Promise((_resolve, reject) => (fail = reject))) as Session['request']
    const store = stores.at(-1) as UploadStore
    const files = [{ fileId: 'f-1', kind: 'attachment' as const, name: 'a.txt', type: 'text/plain', size: 3 }]
    act(() =>
      store.created(uploadsKey('ann@client.example', ACME.id, 'tk-1'), {
        deskId: ACME.id,
        ticketId: 'tk-1',
        request,
        files: files.map((file) => ({ ...file, file: new File(['abc'], file.name) })),
        links: [],
        notice: null,
      }),
    )
    await page.user.click(screen.getByRole('button', { name: e.edit }))
    await screen.findByRole('alertdialog', { name: e.outstandingTitle })
    return { ...page, fail: () => act(async () => fail(new Error('down'))) }
  }
  const editable = (files = [] as ReturnType<typeof file>[]) =>
    reply(200, ticket({ mine: true, editable: true, files }))

  it('closes the question on Stay here, and opens no form', async () => {
    const { user } = await sending(() => editable())
    await user.click(screen.getByRole('button', { name: e.stayHere }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('takes the question away when the ticket under it cannot be read any more', async () => {
    let down = false
    const { fail } = await sending(() => (down ? problem(500, 'internal') : editable()))
    down = true
    await fail()
    await screen.findByText(states.loadFailed)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows on the way back what the ticket held when the form opened', async () => {
    let arrived = false
    const { user } = await sending(() => editable(arrived ? [file()] : []))
    arrived = true
    await user.click(screen.getByRole('button', { name: e.editAnyway }))
    await screen.findByRole('textbox', { name: 'Title' })
    await user.click(screen.getByRole('button', { name: catalogs.en.newTicket.cancel }))
    await title()
    expect(screen.getByRole('button', { name: 'Download export.log' })).toBeTruthy()
  })
})

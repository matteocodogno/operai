// @vitest-environment jsdom
/** S6, the new ticket form: what is sent, once; what is refused, and that nothing typed is ever lost. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, BETA, frameHeader, me, problem, renderPortal, signedIn, signedOut } from '../test-support/portal'
import {
  CREATE,
  attach,
  button,
  creations,
  deferred,
  desk,
  editorBox,
  filled,
  insertPicture,
  openForm,
  reply,
  sendButton,
  textFile,
  titleBox,
  write,
} from '../test-support/newTicket'
import { ticket } from '../test-support/tickets'

const t = catalogs.en.newTicket
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('the form', () => {
  it('has a required title, a description with no placeholder and no style of its own, and says who reads it', async () => {
    desk()
    await openForm()
    expect(titleBox().getAttribute('aria-required')).toBe('true')
    expect(titleBox().maxLength).toBe(200)
    expect(screen.getByText(t.descriptionHint(10))).toBeTruthy()
    expect(screen.getByText(t.readers)).toBeTruthy()
    expect(document.querySelector('[data-placeholder]:not([data-placeholder=""])')).toBeNull()
    expect(document.querySelector('style[data-tiptap-style]')).toBeNull()
    expect(document.querySelectorAll('form form')).toHaveLength(0)
  })

  it('has no placeholder in Italian either', async () => {
    desk()
    const { user } = await openForm()
    await user.click(button('Italiano'))
    expect(screen.getByRole('textbox', { name: 'Descrizione' })).toBeTruthy()
    expect(document.querySelector('[data-placeholder]:not([data-placeholder=""])')).toBeNull()
  })

  it('refuses an empty title at the field, with the focus, and sends nothing', async () => {
    const api = desk()
    const { user } = await openForm()
    await user.type(titleBox(), '   ')
    await user.click(sendButton())
    expect(screen.getByText(t.titleRequired)).toBeTruthy()
    expect(titleBox().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(titleBox())
    expect(api.count(CREATE)).toBe(0)
  })

  it('sends the title trimmed and the text under an id of its own, then shows the ticket', async () => {
    const { api, user, router } = await filled()
    await user.click(sendButton())
    expect(await screen.findByText(t.sent)).toBeTruthy()
    const [body] = creations(api)
    expect(body!.ticketId).toMatch(UUID4)
    expect(body).toEqual({
      ticketId: body!.ticketId,
      title: 'The export fails',
      description: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'It stops at 80%.' }] }],
      },
    })
    expect(router.state.location.pathname).toBe(`/d/desk-acme/t/${body!.ticketId}`)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('leaves the description out when nothing was written', async () => {
    const api = desk()
    const { user } = await openForm()
    await user.type(titleBox(), 'Only a title')
    await user.click(sendButton())
    await screen.findByText(t.sent)
    expect(Object.keys(creations(api)[0]!).sort()).toEqual(['ticketId', 'title'])
  })

  it('sends one request however often Send is pressed, and holds the fields meanwhile', async () => {
    const answer = deferred()
    const { api, user } = await filled({ [CREATE]: () => answer.promise })
    await user.click(sendButton())
    const busy = button(t.sending)
    await user.click(busy)
    await user.type(titleBox(), '{Enter}')
    expect(api.count(CREATE)).toBe(1)
    expect(titleBox().closest('[inert]')).not.toBeNull()
    expect(editorBox().closest('[inert]')).not.toBeNull()
    await act(async () => answer.resolve(problem(503, 'desk_unconfigured')))
    expect(titleBox().closest('[inert]')).toBeNull()
  })

  it.each([
    ['no answer', new TypeError('offline')],
    ['a server fault', problem(500, 'unknown')],
    ['tickets_unavailable', problem(503, 'tickets_unavailable')],
    ['an answer that cannot be read', reply(201, { ticket: 1 })],
  ])('after %s it says it may have arrived, and retries under the same ids', async (_name, failure) => {
    const { api, user } = await filled({ [CREATE]: failure })
    attach(textFile())
    await user.click(sendButton())
    expect((await screen.findByRole('alert')).textContent).toContain(t.unconfirmed)
    expect(titleBox().value).toBe('  The export fails ')
    expect(editorBox().textContent).toBe('It stops at 80%.')
    expect(screen.getByText('log.txt')).toBeTruthy()
    await user.click(sendButton())
    await waitFor(() => expect(api.count(CREATE)).toBe(2))
    const [first, second] = creations(api)
    expect(second).toEqual(first)
    expect(first!.files![0]!.fileId).toMatch(UUID4)
  })

  it.each([
    ['429 with a wait', problem(429, 'too_many_requests', { 'Retry-After': '90' }), t.tooMany(2)],
    ['429 without one', problem(429, 'too_many_requests'), t.tooMany(null)],
    ['storage_unavailable', problem(503, 'storage_unavailable'), t.storageDown],
    ['desk_unconfigured', problem(503, 'desk_unconfigured'), t.unconfigured],
  ])('says what %s means and keeps everything', async (_name, refusal, sentence) => {
    const { user } = await filled({ [CREATE]: refusal })
    await user.click(sendButton())
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(titleBox().value).toBe('  The export fails ')
    expect(editorBox().textContent).toBe('It stops at 80%.')
    expect(sendButton().getAttribute('aria-disabled')).toBeNull()
  })

  it.each([
    ['the title', problem(400, 'validation_failed', {}, { field: 'title' }), t.titleRequired],
    ['the description', problem(400, 'validation_failed', {}, { field: 'description' }), t.descriptionRefused],
    ['a body too large', problem(413, 'unknown'), t.descriptionRefused],
    ['a picture it cannot find', problem(422, 'image_not_found'), t.descriptionRefused],
    ['a file', problem(400, 'validation_failed', {}, { field: 'files' }), t.fileRefused],
    ['a file type', problem(422, 'file_type_not_allowed'), t.fileRefused],
    ['a file size', problem(422, 'file_too_large'), t.fileRefused],
  ])('puts a refusal of %s at its field and keeps everything', async (_name, refusal, sentence) => {
    const { user } = await filled({ [CREATE]: refusal })
    await user.click(sendButton())
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(editorBox().textContent).toBe('It stops at 80%.')
    expect(document.activeElement).not.toBe(document.body)
  })

  it('keeps the form and stops sending once the project takes no tickets', async () => {
    const { api, user } = await filled()
    api.routes[CREATE] = () => {
      api.routes['GET /me'] = reply(200, me({ ...ACME, acceptsTickets: false }))
      return problem(409, 'project_not_open')
    }
    const readsBefore = api.count('GET /me')
    await user.click(sendButton())
    expect(await screen.findByText(t.closed)).toBeTruthy()
    await waitFor(() => expect(api.count('GET /me')).toBe(readsBefore + 1))
    expect(titleBox().value).toBe('  The export fails ')
    expect(sendButton().getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(sendButton().getAttribute('aria-describedby')!)?.textContent).toContain(t.closed)
    await user.click(sendButton())
    expect(api.count(CREATE)).toBe(1)
  })

  it('is not offered on a desk that takes no tickets when it is opened', async () => {
    desk({ 'GET /me': reply(200, me({ ...ACME, acceptsTickets: false })) })
    renderPortal('/d/desk-acme/new')
    expect(await screen.findByText(catalogs.en.tickets.closedDesk)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('keeps what was typed and chosen when the language changes, and says the refusal anew', async () => {
    const { user } = await filled({ [CREATE]: problem(503, 'desk_unconfigured') })
    attach(textFile())
    await user.click(sendButton())
    await screen.findByText(t.unconfigured)
    await user.click(button('Italiano'))
    expect(screen.getByText(catalogs.it.newTicket.unconfigured)).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Titolo' }).value).toBe('  The export fails ')
    expect(screen.getByRole('textbox', { name: 'Descrizione' }).textContent).toBe('It stops at 80%.')
    expect(screen.getByText('log.txt')).toBeTruthy()
  })
})

describe('moving between two desks’ new tickets', () => {
  it('puts the focus on the heading of the form arrived at', async () => {
    desk({ 'GET /me': signedIn(ACME, BETA) })
    const { router } = await openForm()
    await act(() => router.navigate({ to: '/d/$deskId/new', params: { deskId: BETA.id } }))
    await screen.findByRole('heading', { level: 1, name: BETA.name })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 })))
  })
})

describe('the files of the form', () => {
  it.each([
    ['a type not taken', textFile('a.zip', 'application/zip'), t.wrongType('a.zip')],
    ['too large', textFile('big.txt', 'text/plain', 20 * 1024 * 1024 + 1), t.tooLarge('big.txt')],
  ])('refuses at once a file of %s, naming it', async (_name, file, sentence) => {
    desk()
    await openForm()
    attach(file, textFile('fine.txt'))
    expect(screen.getByText(sentence)).toBeTruthy()
    expect(screen.getByText('fine.txt')).toBeTruthy()
    expect(screen.queryByRole('button', { name: `Remove ${file.name}` })).toBeNull()
  })

  it('takes ten files and refuses the eleventh, chosen together or one by one', async () => {
    desk()
    await openForm()
    attach(...Array.from({ length: 9 }, (_, i) => textFile(`${i}.txt`)))
    attach(textFile('ten.txt'), textFile('eleven.txt'))
    expect(screen.getByText('ten.txt')).toBeTruthy()
    expect(screen.queryByText('eleven.txt')).toBeNull()
    expect(screen.getByText(t.tooManyFiles(10))).toBeTruthy()
    await insertPicture(textFile('twelve.png', 'image/png'))
    expect(screen.queryByAltText('twelve')).toBeNull()
  })

  it('counts a picture, and not one taken out of the text again', async () => {
    const api = desk()
    const { user } = await openForm()
    await user.type(titleBox(), 'T')
    await insertPicture(textFile('gone.png', 'image/png'))
    const { editor } = editorBox() as HTMLElement & { editor: import('@tiptap/core').Editor }
    act(() => {
      editor.commands.clearContent(true)
    })
    attach(...Array.from({ length: 10 }, (_, i) => textFile(`${i}.txt`)))
    expect(screen.getByText('9.txt')).toBeTruthy()
    await user.click(sendButton())
    await waitFor(() => expect(api.count(CREATE)).toBe(1))
    expect(creations(api)[0]!.files!.map((file) => file.name)).not.toContain('gone.png')
    expect(creations(api)[0]!.description).toBeUndefined()
  })

  it('sends a picture under the id its node carries', async () => {
    const api = desk()
    const { user } = await openForm()
    await user.type(titleBox(), 'T')
    await insertPicture(textFile('shot.png', 'image/png'))
    await user.click(sendButton())
    await waitFor(() => expect(api.count(CREATE)).toBe(1))
    const [body] = creations(api)
    const [declared] = body!.files!
    expect(declared).toMatchObject({ kind: 'image', name: 'shot.png', type: 'image/png', size: 3 })
    expect(JSON.stringify(body!.description)).toContain(`"fileId":"${declared!.fileId}"`)
    expect(JSON.stringify(body!.description)).not.toContain('local:')
  })

  it('refuses a description that is too long before sending it', async () => {
    const api = desk()
    const { user } = await openForm()
    await user.type(titleBox(), 'T')
    write('a'.repeat(128 * 1024))
    await user.click(sendButton())
    expect(screen.getByText(t.descriptionTooLong)).toBeTruthy()
    expect(api.count(CREATE)).toBe(0)
    expect(document.activeElement).toBe(editorBox())
  })
})

describe('a ticket that was already sent (R-G4)', () => {
  /** Sent once without an answer, then answered `id_taken`; `found` is what reading that id says. */
  async function takenAfterSilence(found: (ticketId: string, title: string) => Response | Error) {
    const { api, user, router } = await filled({ [CREATE]: new TypeError('offline') })
    await user.click(sendButton())
    await screen.findByRole('alert')
    const { ticketId } = creations(api)[0]!
    api.routes[`GET /desks/desk-acme/tickets/${ticketId}`] = () => found(ticketId, 'The export fails')
    api.routes[CREATE] = problem(409, 'id_taken')
    return { api, user, router, ticketId }
  }
  const mine = (ticketId: string, title: string) => reply(200, ticket({ id: ticketId, title, mine: true }))

  it('shows it, when the form is as it was first sent', async () => {
    const { user, router, ticketId } = await takenAfterSilence(mine)
    await user.click(sendButton())
    expect(await screen.findByText(t.alreadySent)).toBeTruthy()
    expect(router.state.location.pathname).toBe(`/d/desk-acme/t/${ticketId}`)
  })

  it('stays on the form when it was changed since, and leads to the ticket without asking', async () => {
    const { api, user, router, ticketId } = await takenAfterSilence(mine)
    await user.type(titleBox(), ' and more')
    await user.click(sendButton())
    expect(await screen.findByText(t.alreadySentChanged)).toBeTruthy()
    expect(sendButton().getAttribute('aria-disabled')).toBe('true')
    await user.click(sendButton())
    expect(api.count(CREATE)).toBe(2)
    expect(titleBox().value).toContain('and more')
    await user.click(screen.getByRole('button', { name: t.openTicket }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/d/desk-acme/t/${ticketId}`))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it.each([
    ['is not found', () => problem(404, 'ticket_not_found')],
    ['is not mine', (id: string, title: string) => reply(200, ticket({ id, title, mine: false }))],
  ])('draws new ids when the ticket of that id %s', async (_name, found) => {
    const { api, user, ticketId } = await takenAfterSilence(found)
    await user.click(sendButton())
    expect(await screen.findByText(t.notSent)).toBeTruthy()
    api.routes[CREATE] = problem(503, 'desk_unconfigured')
    await user.click(sendButton())
    await waitFor(() => expect(api.count(CREATE)).toBe(3))
    expect(creations(api)[2]!.ticketId).not.toBe(ticketId)
  })

  it('says it cannot confirm when that ticket cannot be read, and keeps the ids', async () => {
    const { api, user, ticketId } = await takenAfterSilence(() => new TypeError('offline'))
    await user.click(sendButton())
    await waitFor(() => expect(api.count(`GET /desks/desk-acme/tickets/${ticketId}`)).toBe(1))
    expect((await screen.findByRole('alert')).textContent).toContain(t.unconfirmed)
    await user.click(sendButton())
    await waitFor(() => expect(api.count(CREATE)).toBe(3))
    expect(creations(api)[2]!.ticketId).toBe(ticketId)
  })
})

describe('leaving the form', () => {
  const leaveLink = () => screen.getByRole('link', { name: catalogs.en.tickets.back })
  const question = () => screen.findByRole('alertdialog', { name: t.discardTitle })

  it('goes at once from a form nobody touched', async () => {
    desk()
    const { user, router } = await openForm()
    await user.click(leaveLink())
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it.each([
    ['the back link', () => leaveLink()],
    ['Cancel', () => button(t.cancel)],
  ])('asks first at %s, and stays on Keep editing', async (_name, way) => {
    const { user, router } = await filled()
    await user.click(way())
    const dialog = await question()
    expect(document.querySelectorAll('form form')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: t.keepEditing }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(router.state.location.pathname).toBe('/d/desk-acme/new')
    expect(titleBox().value).toBe('  The export fails ')

    await user.click(way())
    await user.click(within(await question()).getByRole('button', { name: t.discard }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
  })

  it('asks first at Back', async () => {
    desk()
    const { user, router } = renderPortal('/d/desk-acme', { browser: true })
    await user.click(await screen.findByRole('link', { name: catalogs.en.tickets.newTicket }))
    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'x')
    act(() => window.history.back())
    // The browser has moved already; keeping on editing brings it back.
    await user.click(within(await question()).getByRole('button', { name: t.keepEditing }))
    await waitFor(() => expect(window.location.pathname).toBe('/d/desk-acme/new'))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' }).value).toBe('x')
    router.history.destroy()
  })

  it('asks before signing out, and signs out only on Discard', async () => {
    const { api, user } = await filled({ 'POST /sign-out': reply(204) })
    const signOut = () => within(frameHeader()).getByRole('button', { name: catalogs.en.frame.signOut })
    await user.click(signOut())
    await user.click(within(await question()).getByRole('button', { name: t.keepEditing }))
    expect(api.count('POST /sign-out')).toBe(0)
    await user.click(signOut())
    await user.click(within(await question()).getByRole('button', { name: t.discard }))
    await waitFor(() => expect(api.count('POST /sign-out')).toBe(1))
    expect(await screen.findByText(catalogs.en.session.signedOut)).toBeTruthy()
  })

  it('has the browser ask before the tab closes, only once something was typed', async () => {
    desk()
    const { user, router } = renderPortal('/d/desk-acme/new', { browser: true })
    const box = await screen.findByRole('textbox', { name: 'Title' })
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(unload()).toBe(false)
    await user.type(box, 'x')
    expect(unload()).toBe(true)
    router.history.destroy()
  })

  it('keeps the text through the end of the session, and sends under the same ids after signing in', async () => {
    const { api, user } = await filled({
      [CREATE]: signedOut(),
      'POST /sign-in/code': reply(202, { sent: true }),
    })
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = reply(200, me())
      api.routes[CREATE] = problem(503, 'desk_unconfigured')
      return reply(200, { desks: [] })
    }
    await user.click(sendButton())
    await screen.findByRole('dialog', { name: catalogs.en.session.againTitle })
    expect(screen.queryByText(t.unconfirmed)).toBeNull()
    await user.click(button(catalogs.en.signIn.sendCode))
    await user.type(await screen.findByRole('textbox', { name: catalogs.en.signIn.code }), '12345678{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(titleBox().value).toBe('  The export fails ')
    await user.click(sendButton())
    await screen.findByText(t.unconfigured)
    expect(creations(api)[1]).toEqual(creations(api)[0])
  })

  it('gives way to the desk that is gone, without asking', async () => {
    const { api, user } = await filled()
    api.routes[CREATE] = () => {
      api.routes['GET /me'] = reply(200, me({ id: 'desk-beta', name: 'Beta app', acceptsTickets: true }))
      return problem(404, 'desk_not_found')
    }
    await user.click(sendButton())
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

/**
 * jsdom leaves the focus inside an `inert` subtree, a browser drops it onto the body: what is pinned here is that the
 * form moves the focus itself. The loss is proven in shell/e2e/desk-portal.spec.ts.
 */
describe('the focus while a ticket is sent (WCAG 2.4.3)', () => {
  type User = Awaited<ReturnType<typeof filled>>['user']

  it.each([
    ['Enter in the title', (user: User) => user.type(titleBox(), '{Enter}')],
    ['a click', (user: User) => user.click(sendButton())],
    [
      'the keyboard on the button',
      async (user: User) => {
        sendButton().focus()
        await user.keyboard(' ')
      },
    ],
    // Safari gives a clicked button no focus: the send starts with the focus on the body.
    ['a submit with the focus nowhere', async () => act(() => fireEvent.submit(titleBox().closest('form')!))],
  ])('is on the send button after %s, while it runs and after a refusal', async (_name, press) => {
    const answer = deferred()
    const { user } = await filled({ [CREATE]: () => answer.promise })
    ;(document.activeElement as HTMLElement).blur()
    await press(user)
    expect(document.activeElement).toBe(button(t.sending))
    await act(async () => answer.resolve(problem(503, 'desk_unconfigured')))
    expect(document.activeElement).toBe(sendButton())
  })

  it('goes to the field the server refuses', async () => {
    const answer = deferred()
    const { user } = await filled({ [CREATE]: () => answer.promise })
    await user.click(sendButton())
    expect(document.activeElement).toBe(button(t.sending))
    await act(async () => answer.resolve(problem(400, 'validation_failed', {}, { field: 'title' })))
    expect(document.activeElement).toBe(titleBox())
  })

  it('is left where the guest put it while the send ran', async () => {
    const answer = deferred()
    const { user } = await filled({ [CREATE]: () => answer.promise })
    await user.type(titleBox(), '{Enter}')
    // Choosing a language draws the form again while it is still sending.
    await user.click(button('Italiano'))
    expect(document.activeElement).toBe(button('English'))
    await act(async () => answer.resolve(problem(503, 'desk_unconfigured')))
    expect(document.activeElement).toBe(button('English'))
  })
})

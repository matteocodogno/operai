// @vitest-environment jsdom
/**
 * The new ticket form's decisions (design § S6, R-G4): what a refusal is told as and whether it means nothing was
 * written, what counts as unsaved work, what is left behind on leaving, and the check before a send.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import {
  attach,
  BUCKET,
  button,
  CREATE,
  creations,
  deferred,
  desk,
  editorOf,
  filled,
  insertPicture,
  openForm,
  reply,
  sendButton,
  textFile,
  titleBox,
  write,
} from '../test-support/newTicket'
import { ACME, me, problem, signedOut } from '../test-support/portal'
import { ticket } from '../test-support/tickets'

const t = catalogs.en.newTicket

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
})

type Api = ReturnType<typeof desk>
const ticketRead = (ticketId: string) => `GET /desks/desk-acme/tickets/${ticketId}`
const mine = (ticketId: string) => reply(200, ticket({ id: ticketId, mine: true }))
/** The next creation is answered `id_taken`, and reading the id sent then gives `found`. */
function taken(api: Api, found: (ticketId: string) => Response | Error | Promise<Response> = mine) {
  api.routes[CREATE] = (body) => {
    const { ticketId } = body as { ticketId: string }
    api.routes[ticketRead(ticketId)] = () => found(ticketId) as Response
    return problem(409, 'id_taken')
  }
}
const pressAndAnswer = async (user: Awaited<ReturnType<typeof filled>>['user'], api: Api, count: number) => {
  await user.click(sendButton())
  await waitFor(() => expect(api.count(CREATE)).toBe(count))
  await screen.findByRole('button', { name: t.send })
}

describe('which refusal means that nothing was written (R-G4)', () => {
  it.each([
    ['400', () => problem(400, 'validation_failed', {}, { field: 'title' })],
    ['413', () => problem(413, 'unknown')],
    ['422', () => problem(422, 'file_type_not_allowed')],
    ['429', () => problem(429, 'too_many_requests')],
    ['storage_unavailable', () => problem(503, 'storage_unavailable')],
    ['storage_unconfigured', () => problem(503, 'storage_unconfigured')],
    ['desk_unconfigured', () => problem(503, 'desk_unconfigured')],
  ])('after %s, the form is compared with the send that did reach the server', async (_name, refusal) => {
    const { api, user } = await filled({ [CREATE]: refusal })
    await pressAndAnswer(user, api, 1)
    await user.type(titleBox(), 'again')
    api.routes[CREATE] = new TypeError('offline')
    await pressAndAnswer(user, api, 2)
    taken(api)
    await user.click(sendButton())
    expect(await screen.findByText(t.alreadySent)).toBeTruthy()
    expect(screen.queryByText(t.alreadySentChanged)).toBeNull()
  })

  it.each([
    ['no answer', () => new TypeError('offline')],
    ['500', () => problem(500, 'unknown')],
    ['tickets_unavailable', () => problem(503, 'tickets_unavailable')],
    ['a 201 that cannot be read', () => reply(201, { ticket: 1 })],
  ])('after %s, what was changed since is said not to be in the ticket', async (_name, failure) => {
    const { api, user } = await filled({ [CREATE]: failure() })
    await pressAndAnswer(user, api, 1)
    await user.type(titleBox(), 'again')
    taken(api)
    await user.click(sendButton())
    expect(await screen.findByText(t.alreadySentChanged)).toBeTruthy()
    expect(titleBox().value).toContain('again')
  })

  it('takes `id_taken` on the very first press for a ticket already sent, not for one to send anew', async () => {
    const { api, user } = await filled()
    taken(api)
    await user.click(sendButton())
    expect(await screen.findByText(t.alreadySent)).toBeTruthy()
    expect(screen.queryByText(t.notSent)).toBeNull()
  })
})

describe('how a refusal is told', () => {
  it('says files cannot be saved when storage is not set up', async () => {
    const { user } = await filled({ [CREATE]: problem(503, 'storage_unconfigured') })
    await user.click(sendButton())
    expect(await screen.findByText(t.storageDown)).toBeTruthy()
  })

  it('says a closed project at once, even before `/me` has answered', async () => {
    const { api, user } = await filled()
    api.routes[CREATE] = () => {
      api.routes['GET /me'] = () => deferred().promise as Promise<Response>
      return problem(409, 'project_not_open')
    }
    await user.click(sendButton())
    expect(await screen.findByText(t.closed)).toBeTruthy()
    expect(screen.queryByText(t.unconfirmed)).toBeNull()
    expect(sendButton().getAttribute('aria-disabled')).toBe('true')
  })

  it('does not say the ticket may have been sent when the desk is gone', async () => {
    const { api, user } = await filled()
    api.routes[CREATE] = () => {
      api.routes['GET /me'] = () => deferred().promise as Promise<Response>
      return problem(404, 'desk_not_found')
    }
    await pressAndAnswer(user, api, 1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes a typed form when the desk turns out to take no tickets, and sends nothing', async () => {
    const { api, user } = await filled()
    api.routes['GET /me'] = reply(200, me({ ...ACME, acceptsTickets: false }))
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    })
    expect(await screen.findByText(t.closed)).toBeTruthy()
    expect(titleBox().value).toBe('  The export fails ')
    expect(sendButton().getAttribute('aria-disabled')).toBe('true')
    await user.click(sendButton())
    expect(api.count(CREATE)).toBe(0)
  })

  it('says only that it cannot confirm when the ticket of a taken id cannot be read, whatever the reason', async () => {
    const { api, user } = await filled()
    // The read's own limit must not be told as "nothing was sent": something was.
    taken(api, () => problem(429, 'too_many_requests'))
    await user.click(sendButton())
    expect(await screen.findByText(t.unconfirmed)).toBeTruthy()
    expect(screen.queryByText(t.tooMany(null))).toBeNull()
  })

  it('says nothing under the sign-in dialog when the session ends at that read', async () => {
    const { api, user } = await filled()
    taken(api, () => signedOut())
    await user.click(sendButton())
    expect(await screen.findByRole('dialog', { name: catalogs.en.session.againTitle })).toBeTruthy()
    expect(screen.queryByText(t.unconfirmed)).toBeNull()
  })

  it('takes the last refusal away at the next press', async () => {
    const { api, user } = await filled({ [CREATE]: problem(503, 'desk_unconfigured') })
    await pressAndAnswer(user, api, 1)
    expect(screen.getByText(t.unconfigured)).toBeTruthy()
    api.routes[CREATE] = problem(400, 'validation_failed', {}, { field: 'description' })
    await pressAndAnswer(user, api, 2)
    expect(screen.queryByText(t.unconfigured)).toBeNull()
    expect(screen.getByText(t.descriptionRefused)).toBeTruthy()

    api.routes[CREATE] = problem(503, 'desk_unconfigured')
    await pressAndAnswer(user, api, 3)
    expect(screen.queryByText(t.descriptionRefused)).toBeNull()
  })

  it('keeps the browser from submitting the page itself, which would lose what was typed', async () => {
    desk()
    await openForm()
    let handled = false
    act(() => {
      handled = !fireEvent.submit(titleBox().closest('form')!)
    })
    expect(handled).toBe(true)
  })
})

describe('a field’s error goes when that field is mended', () => {
  it('shows none on a form nobody sent', async () => {
    desk()
    await openForm()
    expect(screen.queryByText(t.titleRequired)).toBeNull()
  })

  it('the title’s stays while the text is written, and goes as the title is typed', async () => {
    desk()
    const { user } = await openForm()
    await user.click(sendButton())
    write('Words.')
    expect(screen.getByText(t.titleRequired)).toBeTruthy()
    await user.type(titleBox(), 'x')
    expect(screen.queryByText(t.titleRequired)).toBeNull()
  })

  it('the description’s stays while the title is typed, and goes as the text is changed', async () => {
    const { user } = await filled({ [CREATE]: problem(400, 'validation_failed', {}, { field: 'description' }) })
    await user.click(sendButton())
    await screen.findByText(t.descriptionRefused)
    await user.type(titleBox(), 'x')
    expect(screen.getByText(t.descriptionRefused)).toBeTruthy()
    write(' More.')
    expect(screen.queryByText(t.descriptionRefused)).toBeNull()
  })
})

it('counts the files again at Send: a picture brought back after the limit was reached sends nothing', async () => {
  const api = desk()
  const { user } = await openForm()
  await user.type(titleBox(), 'T')
  await insertPicture(textFile('back.png', 'image/png'))
  const picture = editorOf().getJSON().content!.find((node) => node.type === 'image')!
  act(() => {
    editorOf().commands.clearContent(true)
  })
  attach(...Array.from({ length: 10 }, (_, i) => textFile(`${i}.txt`)))
  act(() => {
    editorOf().commands.insertContent(picture)
  })
  await user.click(sendButton())
  expect(screen.getByText(t.tooManyFiles(10))).toBeTruthy()
  expect(document.activeElement).toBe(button(t.attachments.add))
  expect(api.count(CREATE)).toBe(0)
})

describe('what counts as unsaved, and what leaving leaves behind', () => {
  const leave = (user: Awaited<ReturnType<typeof filled>>['user']) =>
    user.click(screen.getByRole('link', { name: catalogs.en.tickets.back }))
  const discard = async (user: Awaited<ReturnType<typeof filled>>['user']) =>
    user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: t.discard }))

  it('asks before an attachment alone is thrown away', async () => {
    desk()
    const { user } = await openForm()
    attach(textFile())
    await leave(user)
    expect(screen.getByRole('alertdialog', { name: t.discardTitle })).toBeTruthy()
  })

  it('leads a guest who left during the send nowhere, and uploads nothing', async () => {
    const answer = deferred()
    const { api, user, router } = await filled()
    const create = api.routes[CREATE] as (body: unknown, url: URL) => Response
    let created: Response
    api.routes[CREATE] = (body, url) => {
      created = create(body, url)
      return answer.promise
    }
    attach(textFile())
    await user.click(sendButton())
    await leave(user)
    await discard(user)
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
    await act(async () => answer.resolve(created))
    expect(router.state.location.pathname).toBe('/d/desk-acme')
    expect(api.count(BUCKET)).toBe(0)
  })

  it('nor when they leave while the ticket of a taken id is being read', async () => {
    const found = deferred()
    const { api, user, router } = await filled()
    let ticketId = ''
    taken(api, (id) => {
      ticketId = id
      return found.promise as Promise<Response>
    })
    await user.click(sendButton())
    await waitFor(() => expect(ticketId).not.toBe(''))
    await leave(user)
    await discard(user)
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
    await act(async () => found.resolve(mine(ticketId)))
    expect(router.state.location.pathname).toBe('/d/desk-acme')
    expect(creations(api)).toHaveLength(1)
  })
})

it('shows a picture copied from another ticket as not available, and does not send it', async () => {
  const api = desk()
  const { user } = await openForm()
  await user.type(titleBox(), 'T')
  // What a paste from another ticket's editor leaves: a picture node naming a file this form does not hold.
  write({ type: 'image', attrs: { fileId: 'f-elsewhere', alt: 'shot' } })
  expect((await screen.findByRole('img', { name: 'shot' })).textContent).toBe(catalogs.en.tickets.images.unavailable)
  await user.click(sendButton())
  await waitFor(() => expect(api.count(CREATE)).toBe(1))
  expect(JSON.stringify(creations(api)[0])).not.toContain('f-elsewhere')
})

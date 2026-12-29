// @vitest-environment jsdom
/** The files of a new ticket after it exists (R-B4): one at a time, and none that did not arrive goes unsaid. */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { frameHeader, me, problem, signedOut } from '../test-support/portal'
import {
  BUCKET,
  CREATE,
  attach,
  bodyOf,
  button,
  deferred,
  desk,
  insertPicture,
  openForm,
  reply,
  textFile,
  titleBox,
  upload,
} from '../test-support/newTicket'
import { ticket } from '../test-support/tickets'

const t = catalogs.en.newTicket

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

type Api = ReturnType<typeof desk>
const creation = (api: Api) => bodyOf(api.calls.find((call) => call.request === CREATE)!)
const pathOf = (api: Api, file = 0) => {
  const body = creation(api)
  return `/desks/desk-acme/tickets/${body.ticketId}/files/${body.files![file]!.fileId}`
}
/** Which declared file each post to the bucket carried. */
const posted = (api: Api) =>
  api.calls
    .filter((call) => call.request === BUCKET)
    .map((call) => {
      const key = String((call.body as FormData).get('key'))
      return creation(api).files!.find((file) => key.endsWith(file.fileId))!.name
    })

/** A form with a title and these files, ready to send. */
async function withFiles(names: string[], routes: Parameters<typeof desk>[0] = {}) {
  const api = desk(routes)
  const page = await openForm()
  await page.user.type(titleBox(), 'T')
  attach(...names.map((name) => textFile(name)))
  return { api, ...page, send: () => page.user.click(button(t.send)) }
}

const warning = (names: string) => screen.findByText(t.notUploaded(names))

describe('uploading', () => {
  it('sends one file at a time, fields first, confirms each and then says the ticket was sent', async () => {
    const first = deferred()
    let bucket = 0
    const { api, send } = await withFiles(['a.txt', 'b.txt'], {
      [BUCKET]: () => (bucket++ === 0 ? first.promise : reply(204)),
    })
    await send()
    expect(await screen.findByText(t.uploading(1, 2))).toBeTruthy()
    expect(api.count(BUCKET)).toBe(1)
    expect(screen.queryByText(t.sent)).toBeNull()
    await act(async () => first.resolve(reply(204)))
    expect(await screen.findByText(t.sent)).toBeTruthy()
    expect(posted(api)).toEqual(['a.txt', 'b.txt'])
    const form = api.calls.find((call) => call.request === BUCKET)!.body as FormData
    expect([...form.keys()]).toEqual(['key', 'policy', 'file'])
    expect(api.count(`POST ${pathOf(api, 0)}/confirm`)).toBe(1)
    expect(api.count(`POST ${pathOf(api, 1)}/confirm`)).toBe(1)
    // The ticket is read again, so it shows what arrived.
    expect(await screen.findByRole('button', { name: 'Download b.txt' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the pictures of the text once they have arrived', async () => {
    const api = desk()
    const { user } = await openForm()
    await user.type(titleBox(), 'T')
    await insertPicture(textFile('shot.png', 'image/png'))
    const create = api.routes[CREATE] as (body: unknown, url: URL) => Response
    api.routes[CREATE] = (body, url) => {
      const answer = create(body, url)
      const sent = body as ReturnType<typeof bodyOf>
      api.routes[`GET /desks/desk-acme/tickets/${sent.ticketId}`] = () =>
        reply(200, ticket({ id: sent.ticketId, description: sent.description as never, files: api.arrived }))
      return answer
    }
    await user.click(button(t.send))
    await screen.findByText(t.sent)
    await waitFor(() =>
      expect(screen.getByRole<HTMLImageElement>('img', { name: 'shot' }).src).toContain('bucket.test'),
    )
  })

  it('renews a link the bucket refuses, once', async () => {
    let bucket = 0
    const { api, send } = await withFiles(['a.txt'], { [BUCKET]: () => reply(bucket++ === 0 ? 403 : 204) })
    await send()
    expect(await screen.findByText(t.sent)).toBeTruthy()
    expect(api.count(`POST ${pathOf(api)}/upload`)).toBe(1)
    expect(api.count(BUCKET)).toBe(2)
  })

  it('says which file the bucket refused twice, and goes on with the others', async () => {
    let bucket = 0
    const { api, send } = await withFiles(['a.txt', 'b.txt'], {
      [BUCKET]: () => (bucket++ < 2 ? new TypeError('cut') : reply(204)),
    })
    await send()
    expect(await warning('a.txt')).toBeTruthy()
    expect(posted(api)).toEqual(['a.txt', 'a.txt', 'b.txt'])
    expect(screen.queryByText(t.sent)).toBeNull()
    expect(button(t.tryAgain)).toBeTruthy()
    expect(button(t.leaveOut)).toBeTruthy()
  })

  it('asks for a new link for one it has held for 45 s, before using it', async () => {
    const first = deferred()
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let bucket = 0
    const { api, send } = await withFiles(['a.txt', 'b.txt'], {
      [BUCKET]: () => (bucket++ === 0 ? first.promise : reply(204)),
    })
    await send()
    await screen.findByText(t.uploading(1, 2))
    now += 45_000
    await act(async () => first.resolve(reply(204)))
    await screen.findByText(t.sent)
    expect(api.count(`POST ${pathOf(api, 0)}/upload`)).toBe(0)
    expect(api.count(`POST ${pathOf(api, 1)}/upload`)).toBe(1)
  })

  it('counts a file that is already stored as uploaded', async () => {
    const { api, send } = await withFiles(['a.txt'], { [BUCKET]: reply(403) })
    api.routes[CREATE] = ((create) => (body: unknown, url: URL) => {
      const answer = create(body, url)
      const sent = body as ReturnType<typeof bodyOf>
      api.routes[`POST /desks/desk-acme/tickets/${sent.ticketId}/files/${sent.files![0]!.fileId}/upload`] = problem(
        409,
        'already_stored',
      )
      return answer
    })(api.routes[CREATE] as (body: unknown, url: URL) => Response)
    await send()
    expect(await screen.findByText(t.sent)).toBeTruthy()
  })

  it('takes a confirm that found nothing as a failed upload, and Try again gets new links', async () => {
    const { api, user, send } = await withFiles(['a.txt'])
    const create = api.routes[CREATE] as (body: unknown, url: URL) => Response
    api.routes[CREATE] = (body, url) => {
      const answer = create(body, url)
      const sent = body as ReturnType<typeof bodyOf>
      const path = `POST /desks/desk-acme/tickets/${sent.ticketId}/files/${sent.files![0]!.fileId}/confirm`
      const confirm = api.routes[path] as () => Response
      let asked = 0
      api.routes[path] = () => (asked++ === 0 ? problem(409, 'upload_missing') : confirm())
      return answer
    }
    await send()
    await warning('a.txt')
    await user.click(button(t.tryAgain))
    expect(await screen.findByText(t.sent)).toBeTruthy()
    expect(api.count(`POST ${pathOf(api)}/upload`)).toBe(1)
    expect(screen.queryByText(t.notUploaded('a.txt'))).toBeNull()
  })

  /** A first post that fails, and a renewal refused with `refusal`: the run meets it on the first of two files. */
  async function refusedRenewal(refusal: () => Response, editable = true) {
    const page = await withFiles(['a.txt', 'b.txt'], { [BUCKET]: reply(403) })
    const create = page.api.routes[CREATE] as (body: unknown, url: URL) => Response
    page.api.routes[CREATE] = (body, url) => {
      const answer = create(body, url)
      const sent = body as ReturnType<typeof bodyOf>
      const at = `/desks/desk-acme/tickets/${sent.ticketId}`
      page.api.routes[`GET ${at}`] = reply(200, ticket({ id: sent.ticketId, mine: true, editable }))
      page.api.routes[`POST ${at}/files/${sent.files![0]!.fileId}/upload`] = refusal
      return answer
    }
    await page.send()
    await warning('a.txt, b.txt')
    return page
  }

  it('stops at the hour’s limit of files and says the wait', async () => {
    const { api } = await refusedRenewal(() => problem(429, 'too_many_requests', { 'Retry-After': '600' }))
    expect(screen.getByText(t.fileLimit(10))).toBeTruthy()
    expect(api.count(BUCKET)).toBe(1)
    expect(button(t.tryAgain)).toBeTruthy()
  })

  it('says files cannot be saved when storage is down', async () => {
    await refusedRenewal(() => problem(503, 'storage_unavailable'))
    expect(screen.getByText(t.filesCannotBeSaved)).toBeTruthy()
    expect(button(t.tryAgain)).toBeTruthy()
  })

  it.each([
    ['upload_expired on a ticket still editable', 'upload_expired', true, t.addWithEdit],
    ['upload_expired on one that is not', 'upload_expired', false, t.cannotAdd],
    ['project_not_open', 'project_not_open', true, t.cannotAdd],
  ])('offers no Try again after %s', async (_name, code, editable, sentence) => {
    await refusedRenewal(() => problem(409, code), editable)
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(screen.queryByRole('button', { name: t.tryAgain })).toBeNull()
    expect(button(t.leaveOut)).toBeTruthy()
  })

  it('leaves them out: the warning goes, the focus is on the ticket’s title, and leaving is free', async () => {
    const { user, router } = await refusedRenewal(() => problem(503, 'storage_unavailable'))
    await user.click(button(t.leaveOut))
    expect(screen.queryByText(t.notUploaded('a.txt, b.txt'))).toBeNull()
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H2'))
    await user.click(screen.getByRole('link', { name: catalogs.en.tickets.back }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it.each([
    ['a link', async () => screen.getByRole('link', { name: catalogs.en.tickets.back })],
    ['sign out', async () => within(frameHeader()).getByRole('button', { name: catalogs.en.frame.signOut })],
  ])('asks before leaving by %s while files are outstanding', async (_name, way) => {
    const { user, router, api } = await refusedRenewal(() => problem(503, 'storage_unavailable'))
    const { pathname } = router.state.location
    await user.click(await way())
    const dialog = await screen.findByRole('alertdialog', { name: t.discardTitle })
    await user.click(within(dialog).getByRole('button', { name: t.keepEditing }))
    expect(router.state.location.pathname).toBe(pathname)
    expect(api.count('POST /sign-out')).toBe(0)
    expect(screen.getByText(t.notUploaded('a.txt, b.txt'))).toBeTruthy()
  })

  it('asks while a file is on its way, and stops uploading after Discard', async () => {
    const first = deferred()
    const { api, user, send, router } = await withFiles(['a.txt', 'b.txt'], { [BUCKET]: () => first.promise })
    await send()
    await screen.findByText(t.uploading(1, 2))
    await user.click(screen.getByRole('link', { name: catalogs.en.tickets.back }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: t.discard }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
    await act(async () => first.resolve(reply(204)))
    expect(api.count(BUCKET)).toBe(1)
  })

  it('keeps the files through the end of the session, to try again after signing in', async () => {
    const { api, user, send } = await withFiles(['a.txt'], {
      [BUCKET]: reply(204),
      'POST /sign-in/code': reply(202, { sent: true }),
    })
    const create = api.routes[CREATE] as (body: unknown, url: URL) => Response
    let confirm: () => Response
    let path = ''
    api.routes[CREATE] = (body, url) => {
      const answer = create(body, url)
      const sent = body as ReturnType<typeof bodyOf>
      path = `POST /desks/desk-acme/tickets/${sent.ticketId}/files/${sent.files![0]!.fileId}/confirm`
      confirm = api.routes[path] as () => Response
      api.routes[path] = signedOut()
      return answer
    }
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = reply(200, me())
      api.routes[path] = confirm
      return reply(200, { desks: [] })
    }
    await send()
    await screen.findByRole('dialog', { name: catalogs.en.session.againTitle })
    await user.click(button(catalogs.en.signIn.sendCode))
    await user.type(await screen.findByRole('textbox', { name: catalogs.en.signIn.code }), '12345678{Enter}')
    await warning('a.txt')
    await user.click(button(t.tryAgain))
    expect(await screen.findByText(t.sent)).toBeTruthy()
  })

  it('uploads what a replayed creation did not bring, by a new link', async () => {
    const { api, user, send } = await withFiles(['a.txt', 'b.txt'], { [CREATE]: new TypeError('offline') })
    await send()
    await screen.findByRole('alert')
    api.routes[CREATE] = (body) => {
      const sent = body as ReturnType<typeof bodyOf>
      api.addTicket(sent)
      // The first is stored; the second is neither stored nor offered a link.
      const stored = { ...sent.files![0]!, id: sent.files![0]!.fileId, uploadedAt: '2026-12-01T10:00:00.000Z' }
      return reply(200, { ticket: ticket({ id: sent.ticketId, mine: true, files: [stored as never] }), uploads: [] })
    }
    await user.click(button(t.send))
    expect(await screen.findByText(t.sent)).toBeTruthy()
    expect(posted(api)).toEqual(['b.txt'])
    expect(api.count(`POST ${pathOf(api, 1)}/upload`)).toBe(1)
  })

  it('takes a link that is no https address as no answer', async () => {
    const { send } = await withFiles(['a.txt'], {
      [CREATE]: (body) => {
        const sent = body as ReturnType<typeof bodyOf>
        const answer = { ...upload(sent.files![0]!.fileId), url: 'http://elsewhere.example/x' }
        return reply(201, { ticket: ticket({ id: sent.ticketId }), uploads: [answer] })
      },
    })
    await send()
    expect((await screen.findByRole('alert')).textContent).toContain(t.unconfirmed)
  })
})

describe('Edit while files of the send are still outstanding (design § S7)', () => {
  const e = catalogs.en.editTicket

  it('asks first: Stay here keeps the retry, Edit anyway drops it', async () => {
    const { send, user } = await withFiles(['a.txt'], { [BUCKET]: () => reply(403) })
    await send()
    await warning('a.txt')

    await user.click(button(e.edit))
    const dialog = screen.getByRole('alertdialog', { name: e.outstandingTitle })
    expect(within(dialog).getByText(e.outstandingBody)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: e.stayHere }))
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
    expect(button(t.tryAgain)).toBeTruthy()

    await user.click(button(e.edit))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: e.editAnyway }))
    expect(titleBox().value).toBe('T')
    await user.click(button(t.cancel))
    await screen.findByRole('button', { name: e.edit })
    expect(screen.queryByText(t.notUploaded('a.txt'))).toBeNull()
  })

  it('opens on the ticket as it is now when files were still going: one that arrived is there', async () => {
    // The first file arrives only once the ticket is already on screen.
    const first = deferred()
    let bucket = 0
    const { send, user } = await withFiles(['a.txt', 'b.txt'], {
      [BUCKET]: () => (bucket++ === 0 ? first.promise : new Promise<never>(() => {})),
    })
    await send()
    await screen.findByRole('button', { name: e.edit })
    expect(screen.queryByRole('button', { name: 'Download a.txt' })).toBeNull()
    await act(async () => first.resolve(reply(204)))
    await screen.findByText(t.uploading(2, 2))
    await user.click(button(e.edit))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: e.editAnyway }))
    expect(await screen.findByRole('button', { name: 'Download a.txt' })).toBeTruthy()
    expect(titleBox().value).toBe('T')
  })
})

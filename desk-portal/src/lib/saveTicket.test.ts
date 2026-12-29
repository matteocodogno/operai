/**
 * One press of Save changes against a small stand-in for the portal's routes (design § S7, plan § portal API): what
 * stops it, what it takes for its own work, and what it must no longer do once the form is left.
 */
import type { DeferredFile } from '@operai/ui/rich-text'
import { describe, expect, it, vi } from 'vitest'
import { file, ticket } from '../test-support/tickets'
import { ApiError } from './api'
import { canonical, openedDoc } from './editTicket'
import { newMemory, saveTicket, type Form } from './saveTicket'
import type { Session } from './session'
import type { FileDecl, PortalTicket } from './types'

const AT = '/desks/desk-acme/tickets/tk-1'
const READ = 'GET '
const PATCH = 'PATCH '
const ADD = 'POST /files'
const CONFIRM = 'POST /files/:id/confirm'
const REMOVE = 'DELETE /files/:id'
const BUCKET = 'BUCKET'

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const doc = (...content: unknown[]) => ({ type: 'doc', content: content as never[] })
const picture = (fileId: string) => ({ type: 'image', attrs: { fileId, alt: null } })

const chosen = (name: string, kind: DeferredFile['kind'] = 'attachment'): DeferredFile => ({
  id: `local:${name}`,
  kind,
  name,
  sizeBytes: 3,
  local: { file: new File(['abc'], name, { type: kind === 'image' ? 'image/png' : 'text/plain' }) },
})
const OLD = { id: 'file-old', kind: 'attachment' as const, name: 'old.log', sizeBytes: 3 }
const TWO = { id: 'file-two', kind: 'attachment' as const, name: 'two.log', sizeBytes: 3 }
/** A ticket with both files on it. */
const BOTH = { files: [file({ id: OLD.id, name: OLD.name }), file({ id: TWO.id, name: TWO.name })] }

type Handler = (body: unknown, fileId: string) => unknown

/** The editor's page of one open ticket of one's own, with `old.log` on it, and the Save button. */
function opening(over: Partial<PortalTicket> = {}) {
  const server = {
    ticket: ticket({ mine: true, editable: true, files: [file({ id: OLD.id, name: OLD.name })], ...over }),
  }
  const declared = new Map<string, FileDecl>()
  const calls: { request: string; body?: unknown }[] = []
  const routes: Record<string, Handler> = {
    [READ]: () => server.ticket,
    [PATCH]: (body) => (server.ticket = { ...server.ticket, ...(body as Partial<PortalTicket>) }),
    [ADD]: (body) => {
      const sent = body as FileDecl
      declared.set(sent.fileId, sent)
      return { fileId: sent.fileId, url: 'https://bucket.test/b', fields: {} }
    },
    [CONFIRM]: (_body, fileId) => {
      const { kind, name } = declared.get(fileId)!
      server.ticket = { ...server.ticket, files: [...server.ticket.files, file({ id: fileId, kind, name })] }
    },
    [REMOVE]: (_body, fileId) => {
      server.ticket = { ...server.ticket, files: server.ticket.files.filter((kept) => kept.id !== fileId) }
    },
  }
  const request = (async (path: string, { method = 'GET', body }: { method?: string; body?: unknown } = {}) => {
    const [, fileId = '', step = ''] = /^\/files\/([^/]+)(\/\w+)?$/.exec(path.slice(AT.length)) ?? []
    const key = `${method} ${fileId ? `/files/:id${step}` : path.slice(AT.length)}`
    calls.push({ request: key, body })
    return routes[key]!(body, fileId)
  }) as Session['request']

  const state = { left: false, bucket: 204 }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      calls.push({ request: BUCKET })
      routes[BUCKET]?.(undefined, '')
      return new Response(null, { status: state.bucket })
    }),
  )

  const opened = {
    title: server.ticket.title,
    text: canonical(openedDoc(server.ticket.description, server.ticket.files).doc),
    fileIds: server.ticket.files.map((kept) => kept.id),
  }
  const memory = newMemory()
  const confirmOverwrite = vi.fn(async () => true)

  return {
    server,
    state,
    confirmOverwrite,
    /** The next call of this route fails; `after`: it did its work first, and only the answer is lost. */
    fail(route: string, error: Error, { after = false } = {}) {
      const real = routes[route]
      routes[route] = (body, fileId) => {
        if (real) routes[route] = real
        else delete routes[route]
        if (after) real?.(body, fileId)
        throw error
      }
    },
    /** The form is left while this route answers. */
    leaveDuring(route: string) {
      const real = routes[route]
      routes[route] = (body, fileId) => {
        state.left = true
        return real?.(body, fileId)
      }
    },
    save: (form: Partial<Form> = {}) =>
      saveTicket({
        deskId: 'desk-acme',
        ticketId: 'tk-1',
        request,
        opened,
        memory,
        confirmOverwrite,
        wanted: () => !state.left,
        form: { title: opened.title, doc: null, pending: [], removed: [], ...form },
      }),
    writes: () => calls.map((call) => call.request).filter((call) => call !== READ),
    patches: () => calls.filter((call) => call.request === PATCH).map((call) => call.body),
    calls,
  }
}

const refusal = (status: number, code: string, members = {}) => new ApiError(status, code, members)
const lost = () => refusal(0, 'network')

/** Every kind of write at once: a removal, two new attachments and a new title. */
const everything: Partial<Form> = { title: 'New', removed: [OLD], pending: [chosen('a.txt'), chosen('b.txt')] }

describe('the session or the desk is gone: the save ends where it is', () => {
  const gone = [refusal(401, 'sign_in_required'), refusal(403, 'no_desk'), refusal(404, 'desk_not_found')]

  it.each(gone.flatMap((error) => [READ, REMOVE, ADD, CONFIRM, PATCH].map((route) => [error.code, route, error])))(
    '%s at %s',
    async (_code, route, error) => {
      const page = opening()
      page.fail(route as string, error as ApiError)
      expect(await page.save(everything)).toEqual({ kind: 'gone' })
      // Nothing comes after the call that was refused.
      expect(page.calls.at(-1)!.request).toBe(route)
    },
  )
})

describe('once the form is left, nothing more is written', () => {
  it.each([
    ['the ticket is read', READ, []],
    ['a file is removed', REMOVE, [REMOVE]],
    ['a file is declared', ADD, [REMOVE, ADD]],
    ['a file is on its way', BUCKET, [REMOVE, ADD, BUCKET]],
    ['a file is confirmed', CONFIRM, [REMOVE, ADD, BUCKET, CONFIRM]],
  ])('left while %s', async (_name, route, written) => {
    const page = opening()
    page.leaveDuring(route)
    expect(await page.save(everything)).toEqual({ kind: 'gone' })
    expect(page.writes()).toEqual(written)
  })

  it('left while a file fails: the next one is not declared', async () => {
    const page = opening()
    page.state.bucket = 403
    page.leaveDuring(BUCKET)
    expect(await page.save(everything)).toEqual({ kind: 'gone' })
    expect(page.writes()).toEqual([REMOVE, ADD, BUCKET])
  })

  it.each([
    ['left while asked about someone else’s change', true, true, { kind: 'gone' }],
    ['Keep editing', false, false, { kind: 'kept' }],
  ])('%s', async (_name, leaves, answer, saved) => {
    const page = opening()
    page.server.ticket = { ...page.server.ticket, title: 'A colleague’s' }
    page.confirmOverwrite.mockImplementation(async () => {
      page.state.left = leaves
      return answer
    })
    expect(await page.save(everything)).toEqual(saved)
    expect(page.confirmOverwrite).toHaveBeenCalledOnce()
    expect(page.writes()).toEqual([])
  })
})

describe('once the form is left, a step that fails is the last one too', () => {
  // Every failure of a removal that does not end the save, and the one that counts as removed.
  const removal: [string, Error][] = [
    ['not_uploader', refusal(403, 'not_uploader')],
    ['image_in_use', refusal(409, 'image_in_use')],
    ['file_not_found', refusal(404, 'file_not_found')],
    ['the write limit', refusal(429, 'too_many_requests', { retryAfterSeconds: 60 })],
    ['storage_unavailable', refusal(503, 'storage_unavailable')],
    ['tickets_unavailable', refusal(503, 'tickets_unavailable')],
    ['desk_unconfigured', refusal(503, 'desk_unconfigured')],
    ['a server error', refusal(500, 'unknown')],
    ['an unreadable answer', refusal(200, 'invalid_response')],
    ['no answer', lost()],
    ['anything else', new Error('boom')],
  ]
  // What would come next: a second removal, a new file, the title.
  const next: [string, Partial<Form>][] = [
    ['a second removal', { title: 'New', removed: [OLD, TWO], pending: [chosen('a.txt')] }],
    ['a new file', { removed: [OLD], pending: [chosen('a.txt')] }],
    ['the title', { title: 'New', removed: [OLD] }],
  ]

  it.each(removal.flatMap(([name, error]) => next.map(([then, form]) => [name, then, error, form] as const)))(
    'a removal fails with %s: %s is not written',
    async (_name, _then, error, form) => {
      const page = opening(BOTH)
      page.fail(REMOVE, error)
      page.leaveDuring(REMOVE)
      expect(await page.save(form)).toEqual({ kind: 'gone' })
      expect(page.writes()).toEqual([REMOVE])
    },
  )

  it.each([
    ['declaring a file', ADD, refusal(422, 'file_too_large'), [REMOVE, ADD]],
    ['declaring a file, at the limit', ADD, refusal(429, 'too_many_requests'), [REMOVE, ADD]],
    ['the upload', BUCKET, new TypeError('cut'), [REMOVE, ADD, BUCKET]],
    ['the confirm', CONFIRM, refusal(409, 'upload_missing'), [REMOVE, ADD, BUCKET, CONFIRM]],
    ['the confirm, as already stored', CONFIRM, refusal(409, 'already_stored'), [REMOVE, ADD, BUCKET, CONFIRM]],
  ])('%s fails: nothing follows', async (_name, route, error, written) => {
    const page = opening()
    page.fail(route, error)
    page.leaveDuring(route)
    expect(await page.save(everything)).toEqual({ kind: 'gone' })
    expect(page.writes()).toEqual(written)
  })

  it('the ticket cannot be read: nothing is written', async () => {
    const page = opening()
    page.fail(READ, lost())
    page.leaveDuring(READ)
    await page.save(everything)
    expect(page.writes()).toEqual([])
  })

  it.each([
    ['is answered', undefined],
    ['fails', lost()],
  ])('the text is sent last: left while it %s, nothing follows', async (_name, error) => {
    const page = opening()
    if (error) page.fail(PATCH, error)
    page.leaveDuring(PATCH)
    await page.save(everything)
    expect(page.writes().at(-1)).toBe(PATCH)
    expect(page.writes()).toHaveLength(8)
  })
})

describe('a bucket’s refusal is a file that did not arrive, whatever its status', () => {
  const two = { title: 'New', pending: [chosen('a.txt'), chosen('b.txt')] }

  // 401 and 429 are projects-api's words for an ended session and for its own limit: a bucket says neither.
  it.each([400, 401, 403, 404, 429, 500, 503])(
    '%i: each file is named, and the text is still saved',
    async (status) => {
      const page = opening()
      page.state.bucket = status
      expect(await page.save(two)).toMatchObject({ kind: 'saved', failed: ['a.txt', 'b.txt'], why: null })
      expect(page.writes()).toEqual([ADD, BUCKET, ADD, BUCKET, PATCH])
    },
  )
})

describe('files that are not taken', () => {
  const two = { title: 'New', pending: [chosen('a.txt'), chosen('b.txt')] }

  it.each([
    [refusal(429, 'too_many_requests', { retryAfterSeconds: 600 }), { kind: 'rate', minutes: 10 }],
    [refusal(429, 'too_many_requests'), { kind: 'rate', minutes: null }],
    [refusal(409, 'too_many_files'), { kind: 'full' }],
    [refusal(503, 'storage_unavailable'), { kind: 'storage' }],
    [refusal(503, 'storage_unconfigured'), { kind: 'storage' }],
  ])('after %s no further file is declared, and the rest is saved', async (error, why) => {
    const page = opening()
    page.fail(ADD, error)
    expect(await page.save(two)).toMatchObject({ kind: 'saved', failed: ['a.txt', 'b.txt'], why })
    expect(page.writes()).toEqual([ADD, PATCH])
  })

  it.each([
    ['the confirm finds nothing', CONFIRM, refusal(409, 'upload_missing')],
    ['the confirm has no answer', CONFIRM, lost()],
    ['the file is too large', ADD, refusal(422, 'file_too_large')],
    ['the upload is cut', BUCKET, new TypeError('cut')],
  ])('when %s, the next file is still sent', async (_name, route, error) => {
    const page = opening()
    page.fail(route, error)
    expect(await page.save(two)).toMatchObject({ kind: 'saved', failed: ['a.txt'], why: null })
    expect(page.server.ticket.files.map((kept) => kept.name)).toEqual(['old.log', 'b.txt'])
  })

  it('counts a file the confirm says is already stored', async () => {
    const page = opening()
    page.fail(CONFIRM, refusal(409, 'already_stored'), { after: true })
    expect(await page.save(two)).toMatchObject({ kind: 'saved', failed: [], why: null })
  })
})

describe('removals that fail', () => {
  const removal = { title: 'New', removed: [OLD] }

  it('takes a file that is already gone as removed', async () => {
    const page = opening()
    page.fail(REMOVE, refusal(404, 'file_not_found'))
    expect(await page.save(removal)).toMatchObject({ kind: 'saved', failed: [], why: null })
  })

  it.each([
    [refusal(403, 'not_uploader'), null],
    [refusal(429, 'too_many_requests', { retryAfterSeconds: 61 }), { kind: 'rate', minutes: 2 }],
  ])('names the file after %s, and saves the rest', async (error, why) => {
    const page = opening()
    page.fail(REMOVE, error)
    expect(await page.save(removal)).toMatchObject({ kind: 'saved', failed: ['old.log'], why })
    expect(page.writes()).toEqual([REMOVE, PATCH])
  })
})

describe('a ticket wellD starts in the middle of a save', () => {
  it('stops there and says what had already been removed and added: attachments, not pictures', async () => {
    const page = opening()
    page.fail(PATCH, refusal(409, 'ticket_not_open'))
    const saved = await page.save({
      removed: [OLD],
      doc: doc(picture('local:shot.png')),
      pending: [chosen('shot.png', 'image'), chosen('a.txt')],
    })
    expect(saved).toMatchObject({ kind: 'blocked', code: 'ticket_not_open', added: ['a.txt'], removed: ['old.log'] })
  })

  it('declares nothing after the refusal, and names no file that did not arrive', async () => {
    const page = opening()
    page.fail(CONFIRM, refusal(409, 'ticket_not_open'))
    expect(await page.save(everything)).toMatchObject({ kind: 'blocked', added: [], removed: ['old.log'] })
    expect(page.writes()).toEqual([REMOVE, ADD, BUCKET, CONFIRM])
  })
})

describe('a save whose answer was lost, then pressed again', () => {
  /** The first press writes, and the guest is told it could not be confirmed. */
  async function lostSave(form: Partial<Form>) {
    const page = opening()
    page.fail(PATCH, lost(), { after: true })
    expect(await page.save(form)).toEqual({ kind: 'unconfirmed' })
    return page
  }
  const start = (page: ReturnType<typeof opening>) =>
    (page.server.ticket = { ...page.server.ticket, state: 'in_progress', editable: false })

  // The server keeps a code block's language and a list's lettering; the portal reads a ticket without them.
  const written: Partial<Form> = {
    doc: doc(
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'x' }] },
      {
        type: 'orderedList',
        attrs: { start: 1, type: 'a' },
        content: [{ type: 'listItem', content: [paragraph('y')] }],
      },
    ),
  }
  const withPicture: Partial<Form> = { doc: doc(picture('local:shot.png')), pending: [chosen('shot.png', 'image')] }

  it.each([
    ['a title', { title: 'New' }],
    ['a text', written],
    ['a text with a new picture', withPicture],
    ['a removal', { title: 'New', removed: [OLD] }],
  ])('does not take %s it wrote for someone else’s change', async (_name, form) => {
    const page = await lostSave(form)
    expect(await page.save(form)).toMatchObject({ kind: 'saved', failed: [] })
    expect(page.confirmOverwrite).not.toHaveBeenCalled()
    // What was done is not done twice.
    expect(page.writes().filter((call) => call !== PATCH)).toEqual(
      'pending' in form ? [ADD, BUCKET, CONFIRM] : 'removed' in form ? [REMOVE] : [],
    )
  })

  it.each([
    ['a title', { title: 'New' }],
    ['a text', written],
    ['a text with a new picture', withPicture],
    ['a removal', { title: 'New', removed: [OLD] }],
  ])('counts %s as saved when the ticket has been started since', async (_name, form) => {
    const page = await lostSave(form)
    start(page)
    const before = page.writes()
    expect(await page.save(form)).toMatchObject({ kind: 'saved', failed: [] })
    expect(page.writes()).toEqual(before)
  })

  it.each([
    ['another title', { title: 'Newer' }],
    ['another text', { title: 'New', doc: doc(paragraph('more')) }],
    ['a removal not yet made', { title: 'New', removed: [OLD] }],
    ['a file not yet sent', { title: 'New', pending: [chosen('a.txt')] }],
  ])('refuses %s once the ticket has been started', async (_name, form) => {
    const page = await lostSave({ title: 'New' })
    start(page)
    expect(await page.save(form)).toMatchObject({ kind: 'blocked', code: 'ticket_not_open' })
    expect(page.writes()).toEqual([PATCH])
  })

  it('sends the opened text back when the guest has undone a change that may have been written', async () => {
    const page = opening()
    const opened = page.server.ticket.description!
    page.fail(PATCH, lost(), { after: true })
    await page.save({ doc: doc(paragraph('changed')) })
    await page.save({ doc: opened })
    expect(page.patches()).toEqual([{ description: doc(paragraph('changed')) }, { description: opened }])
  })
})

describe('which answers to a save mean that nothing was written', () => {
  /** The first press gets `error`; then the ticket says what was sent; then the guest presses with something else. */
  async function pressedAgain(error: ApiError, first: Partial<Form>, then: Partial<Form>) {
    const page = opening()
    page.fail(PATCH, error)
    const answer = await page.save(first)
    page.server.ticket = { ...page.server.ticket, ...(page.patches()[0] as Partial<PortalTicket>) }
    await page.save(then)
    return { answer, asked: page.confirmOverwrite.mock.calls.length }
  }
  const title = (error: ApiError) => pressedAgain(error, { title: 'New' }, { title: 'Newer' })
  const text = (error: ApiError) => pressedAgain(error, { doc: doc(paragraph('one')) }, { doc: doc(paragraph('two')) })

  // A refusal wrote nothing, so the same words on the ticket are a colleague's: ask.
  it.each([
    [refusal(400, 'validation_failed', { field: 'title' }), { kind: 'field', field: 'title' }],
    [refusal(422, 'image_not_found'), { kind: 'field', field: 'picture_gone' }],
    [refusal(429, 'too_many_requests'), { kind: 'too_many', minutes: null }],
    [refusal(503, 'desk_unconfigured'), { kind: 'unconfigured' }],
  ])('%s: asks before writing over it', async (error, answer) => {
    expect(await title(error)).toEqual({ answer, asked: 1 })
    expect(await text(error)).toEqual({ answer, asked: 1 })
  })

  // Anything else may have written: it is this form's own work.
  it.each([lost(), refusal(500, 'unknown'), refusal(503, 'tickets_unavailable'), refusal(200, 'invalid_response')])(
    '%s: does not ask',
    async (error) => {
      expect(await title(error)).toEqual({ answer: { kind: 'unconfirmed' }, asked: 0 })
      expect(await text(error)).toEqual({ answer: { kind: 'unconfirmed' }, asked: 0 })
    },
  )
})

describe('only what the guest changed is sent', () => {
  it('asks the server nothing when a text was touched and left as it was', async () => {
    const page = opening()
    expect(await page.save({ doc: page.server.ticket.description })).toEqual({ kind: 'nothing' })
    expect(page.calls).toEqual([])
  })

  it('leaves out a text that was touched and left as it was', async () => {
    const page = opening()
    await page.save({ title: 'New', doc: page.server.ticket.description })
    expect(page.patches()).toEqual([{ title: 'New' }])
  })

  it('writes no text when the only new picture did not arrive', async () => {
    const page = opening()
    page.fail(ADD, refusal(422, 'file_too_large'))
    const saved = await page.save({
      doc: doc(...page.server.ticket.description!.content!, picture('local:shot.png')),
      pending: [chosen('shot.png', 'image')],
    })
    expect(saved).toMatchObject({ kind: 'saved', failed: ['shot.png'] })
    expect(page.patches()).toEqual([])
  })

  it('leaves a picture taken out of the text to the server: no removal of it is asked', async () => {
    const page = opening()
    page.fail(PATCH, lost())
    await page.save({ doc: doc(picture('local:shot.png')), pending: [chosen('shot.png', 'image')] })
    await page.save({ doc: doc(paragraph('without it')), pending: [chosen('shot.png', 'image')] })
    expect(page.writes()).not.toContain(REMOVE)
  })

  it('takes away an attachment an earlier press stored and the guest then removed', async () => {
    const page = opening()
    page.fail(PATCH, lost())
    await page.save({ title: 'New', pending: [chosen('a.txt')] })
    await page.save({ title: 'New' })
    expect(page.writes()).toContain(REMOVE)
    expect(page.server.ticket.files.map((kept) => kept.name)).toEqual(['old.log'])
  })

  it('reads and writes nothing for a file that never arrived and was then taken off the form', async () => {
    const page = opening()
    page.fail(CONFIRM, refusal(401, 'sign_in_required'))
    await page.save({ pending: [chosen('a.txt')] })
    const before = page.calls.length
    expect(await page.save()).toEqual({ kind: 'nothing' })
    expect(page.calls).toHaveLength(before)
  })
})

describe('what a save uploads, asks about and answers with', () => {
  it('neither declares nor uploads a new picture that is no longer in the text', async () => {
    const page = opening()
    const pending = [chosen('shot.png', 'image')]
    const saved = await page.save({ doc: doc(paragraph('no picture')), pending })
    expect(saved).toMatchObject({ kind: 'saved', failed: [] })
    expect(page.writes()).toEqual([PATCH])
  })

  it.each([
    ['the very text being saved', { description: doc(paragraph('same')) }, { doc: doc(paragraph('same')) }],
    ['without the file being removed', { files: [] }, { removed: [OLD] }],
  ])('does not ask when the ticket already holds %s', async (_name, held, form) => {
    const page = opening()
    page.server.ticket = { ...page.server.ticket, ...held }
    expect(await page.save(form)).toMatchObject({ kind: 'saved' })
    expect(page.confirmOverwrite).not.toHaveBeenCalled()
  })

  it('asks before writing over a text a colleague emptied, after a lost save of the title alone', async () => {
    const page = opening()
    page.fail(PATCH, lost(), { after: true })
    await page.save({ title: 'New' })
    page.server.ticket = { ...page.server.ticket, description: doc({ type: 'paragraph' }) }
    await page.save({ title: 'New', doc: doc(paragraph('mine')) })
    expect(page.confirmOverwrite).toHaveBeenCalledOnce()
  })

  it('names a file that was already gone among those removed, when the save is then refused', async () => {
    const page = opening()
    page.fail(REMOVE, refusal(404, 'file_not_found'))
    page.fail(PATCH, refusal(409, 'ticket_not_open'))
    expect(await page.save({ title: 'New', removed: [OLD] })).toMatchObject({ kind: 'blocked', removed: ['old.log'] })
  })

  it('hands back the ticket as the write answered it, so that the page can show it at once', async () => {
    const page = opening()
    expect(await page.save({ title: 'New' })).toMatchObject({ kind: 'saved', ticket: { id: 'tk-1', title: 'New' } })
  })
})

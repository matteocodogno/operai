// @vitest-environment jsdom
/** Editing one's own open ticket (design § S7): AC-5.5 to AC-5.8, D47, R-B4, R-T4. */
import { act, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import {
  ADD,
  AT,
  attach,
  doc,
  edit,
  editButton,
  emptyText,
  held,
  insertPicture,
  paragraph,
  PATCH,
  READ,
  save,
  TICKET,
} from '../test-support/editTicket'
import { BUCKET, editorBox, textFile, titleBox, write } from '../test-support/newTicket'
import { ACME, deferred, headerTitle, problem, renderPortal, reply, signedIn, signedOut } from '../test-support/portal'
import { file } from '../test-support/tickets'

const t = catalogs.en.editTicket
const tickets = catalogs.en.tickets
const newTicket = catalogs.en.newTicket

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
})

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const heading = () => screen.getByRole('heading', { level: 2 })
const saved = () => screen.findByText(t.saved)
const image = (fileId: string) => ({ type: 'image', attrs: { fileId, alt: 'shot' } })
const picture = (id = 'f-pic') => file({ id, kind: 'image', name: 'shot.png', type: 'image/png', removable: true })
const png = (name = 'new.png') => new File(['abc'], name, { type: 'image/png' })
const rename = async (user: Awaited<ReturnType<typeof edit>>['user'], to: string) => {
  await user.clear(titleBox())
  await user.type(titleBox(), to)
}

describe('who may edit (AC-5.6, AC-5.7, AC-5.8)', () => {
  it.each([
    ['another guest’s', { mine: false }],
    ['a started', { state: 'in_progress' as const, mine: true }],
    ['a done', { state: 'done' as const, mine: true }],
    ['a closed desk’s', { mine: true }],
  ])('offers no Edit on %s ticket', async (_name, over) => {
    held({ editable: false, ...over })
    renderPortal(AT)
    await screen.findByRole('heading', { level: 2, name: 'The export fails' })
    expect(screen.queryByRole('button', { name: t.edit })).toBeNull()
  })

  it('opens the fields prefilled, with no control for the state, and focuses the heading', async () => {
    const api = await edit({ title: 'The export fails', files: [file({ removable: true })] })
    expect(titleBox().value).toBe('The export fails')
    expect(editorBox().textContent).toBe('It stops at 80%.')
    expect(document.activeElement).toBe(heading())
    expect(screen.getByText(newTicket.descriptionHint(20))).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('button', { name: /^(start|done|reopen|close)\b/i })).toBeNull()
    expect(api.writes()).toEqual([])
    expect(document.querySelectorAll('form form')).toHaveLength(0)
  })

  it('offers Remove only on a removable file, and marks a chosen one', async () => {
    await edit({
      files: [file({ removable: true }), file({ id: 'f-theirs', name: 'theirs.pdf', removable: false })],
    })
    expect(button('Remove export.log')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove theirs.pdf' })).toBeNull()
    attach(textFile('more.txt'))
    expect(await screen.findByText(new RegExp(t.pending))).toBeTruthy()
  })
})

describe('leaving the form', () => {
  it('goes back at once when nothing changed, on Cancel and on Save', async () => {
    const api = await edit()
    await api.user.click(button(newTicket.cancel))
    await api.user.click(await editButton())
    await api.user.click(save())
    await editButton()
    expect(api.writes()).toEqual([])
    expect(api.count(READ)).toBe(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByText(t.saved)).toBeNull()
    expect(document.activeElement).toBe(heading())
  })

  it('asks before Cancel or a link throws typed words away', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    await api.user.click(button(newTicket.cancel))
    const dialog = screen.getByRole('alertdialog')
    expect(document.querySelectorAll('form form')).toHaveLength(0)
    await api.user.click(within(dialog).getByRole('button', { name: newTicket.keepEditing }))
    expect(titleBox().value).toBe('Mine')
    await api.user.click(screen.getByRole('link', { name: tickets.back }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    await api.user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: newTicket.discard }))
    await screen.findByRole('heading', { level: 2, name: ACME.name }).catch(() => null)
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull())
  })

  it('writes nothing more once the edit is discarded while a removal is on its way, and it fails', async () => {
    const removal = deferred()
    const remove = `DELETE ${TICKET}/files/file-log`
    const api = await edit({ files: [file({ removable: true })] }, { [remove]: () => removal.promise })
    await rename(api.user, 'Discarded')
    await api.user.click(button('Remove export.log'))
    attach(textFile('more.txt'))
    await api.user.click(save())
    await waitFor(() => expect(api.count(remove)).toBe(1))
    await api.user.click(button(newTicket.cancel))
    await api.user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: newTicket.discard }))
    await editButton()
    removal.resolve(problem(500, 'unknown'))
    // Long enough for a save that goes on to send what comes next.
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(api.writes().map((call) => call.request)).toEqual([remove])
  })

  it('keeps the form and what was typed when the page comes back from the back-forward cache', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    })
    await act(async () => {})
    expect(titleBox().value).toBe('Mine')
  })
})

describe('what is sent (AC-5.5, D47)', () => {
  it('reads the ticket again and sends only the title when only the title changed', async () => {
    const api = await edit()
    await rename(api.user, 'Better title ')
    await api.user.click(save())
    expect(await saved()).toBeTruthy()
    expect(api.count(READ)).toBeGreaterThan(1)
    expect(api.patches()).toEqual([{ title: 'Better title' }])
    expect(screen.getByRole('heading', { level: 2, name: 'Better title' })).toBe(document.activeElement)
  })

  it('sends only the text when only the text changed', async () => {
    const api = await edit()
    write(' Again.')
    await api.user.click(save())
    await saved()
    expect(api.patches()).toEqual([{ description: expect.objectContaining({ type: 'doc' }) }])
    expect(JSON.stringify(api.patches()[0])).toContain('Again.')
  })

  it('refuses an empty title without a request', async () => {
    const api = await edit()
    await api.user.clear(titleBox())
    await api.user.click(save())
    expect(screen.getByText(newTicket.titleRequired)).toBeTruthy()
    expect(document.activeElement).toBe(titleBox())
    expect(api.count(READ)).toBe(1)
  })

  it.each([
    ['text', { description: doc(paragraph('Theirs.')) }],
    ['title', { title: 'Theirs' }],
    ['files', { files: [file({ id: 'f-new' })] }],
  ])('asks before saving over a colleague’s change of the %s', async (_name, change) => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.server.ticket = { ...api.server.ticket, ...change }
    await api.user.click(save())
    const dialog = await screen.findByRole('alertdialog', { name: t.changedTitle })
    expect(within(dialog).getByText(t.changedBody)).toBeTruthy()
    expect(document.querySelectorAll('form form')).toHaveLength(0)
    await api.user.click(within(dialog).getByRole('button', { name: newTicket.keepEditing }))
    expect(api.writes()).toEqual([])
    expect(titleBox().value).toBe('Mine')
    await api.user.click(save())
    await api.user.click(await screen.findByRole('button', { name: t.saveAnyway }))
    await saved()
    // What the guest did not change is not sent, so the colleague's words stay.
    expect(api.patches()).toEqual([{ title: 'Mine' }])
  })

  it('does not ask when the ticket already holds what is being saved', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.server.ticket = { ...api.server.ticket, title: 'Mine' }
    await api.user.click(save())
    await saved()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('a ticket that can no longer be changed (AC-5.6, AC-5.10)', () => {
  const sentences = {
    ticket_not_open: tickets.why.started,
    project_not_open: tickets.why.closed,
    owner_only: tickets.why.onlyOwner,
  }

  it.each([
    ['ticket_not_open', { state: 'in_progress' as const, editable: false }],
    ['project_not_open', { editable: false }],
    ['owner_only', { editable: false, mine: false }],
  ] as const)('writes nothing and keeps the text when the read says %s', async (code, change) => {
    const api = await edit()
    write(' Kept words.')
    api.server.ticket = { ...api.server.ticket, ...change }
    await api.user.click(save())
    expect(await screen.findByText(t.notSaved)).toBeTruthy()
    expect(screen.getByText(sentences[code])).toBeTruthy()
    expect(editorBox().textContent).toContain('Kept words.')
    expect(save().getAttribute('aria-disabled')).toBe('true')
    await api.user.click(save())
    expect(api.writes()).toEqual([])
    await api.user.click(button(t.showTicket))
    await screen.findByText('It stops at 80%.')
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
    expect(document.activeElement).toBe(heading())
  })

  it.each([
    [409, 'ticket_not_open', tickets.why.started],
    [409, 'project_not_open', tickets.why.closed],
    [403, 'owner_only', tickets.why.onlyOwner],
    [404, 'ticket_not_found', tickets.notAvailable],
  ] as const)('says the same when the save itself is refused: %i %s', async (status, code, sentence) => {
    const api = await edit({}, { [PATCH]: () => problem(status, code) })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    expect(await screen.findByText(t.notSaved)).toBeTruthy()
    expect(screen.getByText(sentence)).toBeTruthy()
    expect(titleBox().value).toBe('Mine')
    expect(save().getAttribute('aria-disabled')).toBe('true')
  })

  it('says saved when an earlier save, whose answer was lost, had done it all', async () => {
    let first = true
    const api = await edit()
    api.routes[PATCH] = (body) => {
      api.server.ticket = { ...api.server.ticket, ...(body as object) }
      if (!first) throw new Error('a second PATCH')
      first = false
      return new TypeError('cut')
    }
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await screen.findByText(t.unconfirmed)
    api.server.ticket = { ...api.server.ticket, state: 'in_progress', editable: false }
    await api.user.click(save())
    expect(await saved()).toBeTruthy()
    expect(screen.queryByText(t.notSaved)).toBeNull()
  })
})

describe('the text through the editor', () => {
  const item = (type: string, text: string, attrs?: object) => ({ type, ...attrs, content: [paragraph(text)] })
  // As projects-api answers it and safeDoc keeps it: no heading level, no list type.
  const rich = doc(
    { type: 'heading', content: [{ type: 'text', text: 'Head' }] },
    { type: 'bulletList', content: [item('listItem', 'one')] },
    { type: 'orderedList', attrs: { start: 3 }, content: [item('listItem', 'three')] },
    { type: 'taskList', content: [item('taskItem', 'todo', { attrs: { checked: false } })] },
    item('blockquote', 'quoted'),
    { type: 'codeBlock', content: [{ type: 'text', text: 'code' }] },
    { type: 'horizontalRule' },
    image('f-pic'),
    paragraph('end'),
  )

  it('is no change when typed and then taken back', async () => {
    const api = await edit({ description: rich, files: [picture()] })
    write('x')
    const { editor } = editorBox() as HTMLElement & { editor: { commands: { undo: () => void } } }
    act(() => {
      editor.commands.undo()
    })
    await api.user.click(save())
    await editButton()
    expect(api.writes()).toEqual([])
  })

  it('is sent with every attribute the server’s closed schema asks for', async () => {
    const api = await edit({ description: rich, files: [picture()] })
    write('x')
    await api.user.click(save())
    await saved()
    const sent = (api.patches()[0]!.description as { content: { type: string; attrs?: object }[] }).content
    const attrs = Object.fromEntries(sent.map((node) => [node.type, node.attrs]))
    expect(attrs['heading']).toEqual({ level: 3 })
    expect(attrs['orderedList']).toEqual({ start: 3, type: null })
    expect(attrs['codeBlock']).toEqual({ language: null })
    expect(attrs['image']).toEqual({ fileId: 'f-pic', alt: 'shot' })
    expect(JSON.stringify(sent)).toContain('"checked":false')
  })
})

describe('pictures that never arrived (R-B4, R-T4)', () => {
  const description = doc(paragraph('Words.'), { type: 'blockquote', content: [image('f-gone')] }, image('f-pic'))

  it('takes them out, says so, and counts that alone as no change', async () => {
    const api = await edit({ description, files: [picture()] })
    expect(screen.getByText(t.picturesRemoved)).toBeTruthy()
    expect(editorBox().querySelector('blockquote')).toBeNull()
    await api.user.click(save())
    await editButton()
    expect(api.writes()).toEqual([])
    expect(api.count(READ)).toBe(1)
  })

  it('sends the text without them and without the container they leave empty', async () => {
    const api = await edit({ description, files: [picture()] })
    write(' More.')
    await api.user.click(save())
    await saved()
    const sent = JSON.stringify(api.patches()[0])
    expect(sent).not.toContain('f-gone')
    expect(sent).not.toContain('blockquote')
    expect(sent).toContain('f-pic')
  })

  it('sends one empty paragraph when the text is emptied', async () => {
    const api = await edit()
    emptyText()
    await api.user.click(save())
    await saved()
    expect(api.patches()).toEqual([{ description: { type: 'doc', content: [{ type: 'paragraph' }] } }])
  })

  it('says nothing of pictures when all are there', async () => {
    await edit({ description: doc(image('f-pic')), files: [picture()] })
    expect(screen.queryByText(t.picturesRemoved)).toBeNull()
  })
})

describe('files', () => {
  it('removes on Save, not before, and sends no text', async () => {
    const api = await edit({ files: [file({ removable: true })] })
    await api.user.click(button('Remove export.log'))
    expect(api.writes()).toEqual([])
    await api.user.click(save())
    await saved()
    expect(api.writes().map((call) => call.request)).toEqual([`DELETE ${TICKET}/files/file-log`])
    expect(screen.queryByRole('button', { name: 'Download export.log' })).toBeNull()
  })

  it.each(['not_uploader', 'image_in_use'])('says which file was not removed (%s)', async (code) => {
    const api = await edit(
      { files: [file({ removable: true })] },
      { [`DELETE ${TICKET}/files/file-log`]: () => problem(code === 'not_uploader' ? 403 : 409, code) },
    )
    await api.user.click(button('Remove export.log'))
    await api.user.click(save())
    expect(await screen.findByText(t.filesNotSaved('export.log'))).toBeTruthy()
    expect(screen.queryByText(t.saved)).toBeNull()
  })

  it('adds, sends and confirms an attachment', async () => {
    const api = await edit()
    attach(textFile('more.txt'))
    await api.user.click(save())
    await saved()
    const id = api.declared[0]!.fileId
    expect(api.writes().map((call) => call.request)).toEqual([ADD, BUCKET, `POST ${TICKET}/files/${id}/confirm`])
    expect(api.declared[0]).toEqual({ fileId: id, kind: 'attachment', name: 'more.txt', type: 'text/plain', size: 3 })
    expect(screen.getByRole('button', { name: 'Download more.txt' })).toBeTruthy()
  })

  it('puts the stored id of a new picture in the text it sends', async () => {
    const api = await edit()
    await insertPicture(png())
    await api.user.click(save())
    await saved()
    expect(JSON.stringify(api.patches()[0])).toContain(api.declared[0]!.fileId)
    expect(JSON.stringify(api.patches()[0])).not.toContain('local:')
  })

  it('takes a picture that did not arrive out of what it sends, and names it', async () => {
    const api = await edit({}, { [BUCKET]: reply(403) })
    write(' More.')
    await insertPicture(png())
    await api.user.click(save())
    expect(await screen.findByText(t.filesNotSaved('new.png'))).toBeTruthy()
    expect(api.patches()).toHaveLength(1)
    expect(JSON.stringify(api.patches()[0])).not.toContain('image')
    // Asked once: a file added here has no link renewal.
    expect(api.count(ADD)).toBe(1)
  })

  it.each([
    ['too_many_requests', 429, { 'Retry-After': '120' }, newTicket.fileLimit(2)],
    ['too_many_files', 409, undefined, t.fullTicket(20)],
    ['storage_unavailable', 503, undefined, newTicket.filesCannotBeSaved],
  ] as const)('stops adding at %s, saves the text and says why', async (code, status, headers, sentence) => {
    const api = await edit({}, { [ADD]: () => problem(status, code, headers) })
    await rename(api.user, 'Mine')
    attach(textFile('a.txt'), textFile('b.txt'))
    await api.user.click(save())
    expect(await screen.findByText(t.filesNotSaved('a.txt, b.txt'))).toBeTruthy()
    expect(screen.getByText(sentence)).toBeTruthy()
    expect(api.count(ADD)).toBe(1)
    expect(api.patches()).toEqual([{ title: 'Mine' }])
  })

  it('downloads a stored file from the form', async () => {
    const api = await edit({ files: [file()] })
    api.routes[`GET ${TICKET}/files/file-log/url`] = reply(429)
    await api.user.click(button('Download export.log'))
    expect(await screen.findByText(tickets.files.downloadFailed('export.log'))).toBeTruthy()
  })

  it('counts the files the ticket holds toward its 20', async () => {
    await edit({ files: Array.from({ length: 19 }, (_, n) => file({ id: `f-${n}`, name: `${n}.log` })) })
    attach(textFile('a.txt'), textFile('b.txt'))
    expect(await screen.findByText(newTicket.tooManyFiles(20))).toBeTruthy()
    expect(screen.getByText('a.txt')).toBeTruthy()
    expect(screen.queryByText('b.txt')).toBeNull()
  })
})

describe('Save pressed again (design § S7 step 5)', () => {
  it('does not add twice what arrived, nor remove twice, and does not ask about its own files', async () => {
    let fail = true
    const api = await edit({ files: [file({ removable: true })] })
    const patch = api.routes[PATCH] as (body: unknown) => Response
    api.routes[PATCH] = (body) => (fail ? new TypeError('cut') : patch(body))
    await api.user.click(button('Remove export.log'))
    attach(textFile('more.txt'))
    await insertPicture(png())
    await api.user.click(save())
    await screen.findByText(t.unconfirmed)
    expect(titleBox()).toBeTruthy()
    fail = false
    await api.user.click(save())
    await saved()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.count(ADD)).toBe(2)
    expect(api.count(`DELETE ${TICKET}/files/file-log`)).toBe(1)
    expect(JSON.stringify(api.patches()[1])).toContain(api.declared[1]!.fileId)
  })

  it('declares a file that did not arrive under a new id', async () => {
    let bucket = 0
    const api = await edit({}, { [BUCKET]: () => reply(bucket++ === 0 ? 403 : 204), [PATCH]: () => new TypeError() })
    await rename(api.user, 'Mine')
    attach(textFile('more.txt'))
    await api.user.click(save())
    await screen.findByText(t.unconfirmed)
    await api.user.click(save())
    await waitFor(() => expect(api.count(ADD)).toBe(2))
    expect(api.declared[0]!.fileId).not.toBe(api.declared[1]!.fileId)
  })

  it('knows a file whose confirm lost its answer', async () => {
    const api = await edit({}, { [PATCH]: () => new TypeError() })
    const add = api.routes[ADD] as (body: unknown) => Response
    api.routes[ADD] = (body) => {
      const answer = add(body)
      const id = api.declared[0]!.fileId
      api.routes[`POST ${TICKET}/files/${id}/confirm`] = () => {
        api.server.ticket = { ...api.server.ticket, files: [file({ id, name: 'more.txt', removable: true })] }
        return new TypeError('cut')
      }
      return answer
    }
    await rename(api.user, 'Mine')
    attach(textFile('more.txt'))
    await api.user.click(save())
    await screen.findByText(t.unconfirmed)
    await api.user.click(save())
    await waitFor(() => expect(api.count(PATCH)).toBe(2))
    expect(api.count(ADD)).toBe(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('takes away a file that had arrived and was then removed from the form', async () => {
    let fail = true
    const api = await edit()
    const patch = api.routes[PATCH] as (body: unknown) => Response
    api.routes[PATCH] = (body) => (fail ? new TypeError('cut') : patch(body))
    await rename(api.user, 'Mine')
    attach(textFile('more.txt'))
    await api.user.click(save())
    await screen.findByText(t.unconfirmed)
    const id = api.declared[0]!.fileId
    api.routes[`DELETE ${TICKET}/files/${id}`] = () => reply(204)
    await api.user.click(button('Remove more.txt'))
    fail = false
    await api.user.click(save())
    await saved()
    expect(api.count(`DELETE ${TICKET}/files/${id}`)).toBe(1)
  })

  it('sends a title again after an unanswered save, even when typed back to what it was', async () => {
    let fail = true
    const api = await edit()
    const patch = api.routes[PATCH] as (body: unknown) => Response
    api.routes[PATCH] = (body) => {
      const answer = patch(body)
      return fail ? new TypeError('cut') : answer
    }
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await screen.findByText(t.unconfirmed)
    fail = false
    await rename(api.user, 'The export fails')
    await api.user.click(save())
    await saved()
    expect(api.patches()[1]).toEqual({ title: 'The export fails' })
  })
})

describe('other refusals keep the form', () => {
  it.each([
    [problem(422, 'image_not_found'), t.pictureGone],
    [problem(400, 'validation_failed', undefined, { field: 'description' }), newTicket.descriptionRefused],
    [problem(400, 'validation_failed', undefined, { field: 'title' }), newTicket.titleRequired],
    [problem(503, 'desk_unconfigured'), t.unconfigured],
    [problem(503, 'tickets_unavailable'), t.unconfirmed],
    [problem(429, 'too_many_requests', { 'Retry-After': '60' }), t.tooMany(1)],
  ])('%#', async (answer, sentence) => {
    const api = await edit({}, { [PATCH]: answer })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(titleBox().value).toBe('Mine')
    expect(save().getAttribute('aria-disabled')).toBeNull()
  })

  it.each([
    [problem(429, 'too_many_requests', { 'Retry-After': '60' }), t.tooMany(1)],
    [problem(503, 'desk_unconfigured'), t.unconfigured],
  ])('says why the ticket could not be read before the save (%#)', async (answer, sentence) => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.routes[READ] = answer
    await api.user.click(save())
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(api.writes()).toEqual([])
  })

  it('writes nothing when the ticket cannot be read again', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.routes[READ] = () => new TypeError('cut')
    await api.user.click(save())
    expect(await screen.findByText(t.unconfirmed)).toBeTruthy()
    expect(api.writes()).toEqual([])
  })

  it('stops before the text at a session that ended during the files, and keeps everything', async () => {
    const api = await edit({ files: [file({ removable: true })] }, { [`DELETE ${TICKET}/files/file-log`]: signedOut })
    await rename(api.user, 'Mine')
    await api.user.click(button('Remove export.log'))
    await api.user.click(save())
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(api.patches()).toEqual([])
    expect(titleBox().value).toBe('Mine')
    expect(document.querySelectorAll('form form')).toHaveLength(0)
  })

  it('says what was already removed when the ticket stops taking changes half way', async () => {
    const api = await edit({ files: [file({ removable: true })] }, { [PATCH]: () => problem(409, 'ticket_not_open') })
    await rename(api.user, 'Mine')
    await api.user.click(button('Remove export.log'))
    await api.user.click(save())
    expect(await screen.findByText(t.partlyNotSaved)).toBeTruthy()
    expect(screen.getByText(t.alreadyRemoved('export.log'))).toBeTruthy()
  })

  it('cannot be changed while it is saving, and sends once', async () => {
    const api = await edit({}, { [PATCH]: () => new Promise(() => {}) })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    const busy = await screen.findByRole('button', { name: t.saving })
    await api.user.click(busy)
    expect(titleBox().closest('[inert]')).toBeTruthy()
    expect(api.count(PATCH)).toBe(1)
  })
})

describe('a new title arriving over the open form (AC-10.10)', () => {
  it('changes the header and keeps the text and the chosen files', async () => {
    const answer = deferred()
    const api = held()
    api.routes['GET /me'] = signedIn({ ...ACME, title: 'First' })
    const { user } = renderPortal(AT)
    const press = await editButton()
    await waitFor(() => expect(api.count('GET /me')).toBe(2))
    // The read of **Edit** answers only once something is typed and chosen.
    api.routes['GET /me'] = () => answer.promise as Promise<Response>
    await user.click(press)
    await rename(user, 'Still being written')
    attach(textFile('more.txt'))
    await screen.findByText(new RegExp(t.pending))
    const box = titleBox()
    expect(headerTitle()).toBe('First')

    await act(async () =>
      answer.resolve(reply(200, { email: 'ann@client.example', desks: [{ ...ACME, title: 'Second' }] })),
    )

    await waitFor(() => expect(headerTitle()).toBe('Second'))
    // The same form, not a new one.
    expect(titleBox()).toBe(box)
    expect(box.value).toBe('Still being written')
    expect(screen.getByText(/more\.txt/)).toBeTruthy()
    expect(screen.getByText(new RegExp(t.pending))).toBeTruthy()
  })
})

/** As in NewTicketPage.test.tsx: the loss itself only a browser shows, here the form is held to moving the focus. */
describe('the focus while the changes are saved (WCAG 2.4.3)', () => {
  type User = Awaited<ReturnType<typeof edit>>['user']
  const saving = () => screen.getByRole<HTMLButtonElement>('button', { name: t.saving })
  const slowPatch = () => {
    const answer = deferred()
    return { answer, routes: { [PATCH]: () => answer.promise as Promise<Response> } }
  }

  it.each([
    ['Enter in the title', (user: User) => user.type(titleBox(), '{Enter}')],
    ['a click', (user: User) => user.click(save())],
    [
      'the keyboard on the button',
      async (user: User) => {
        save().focus()
        await user.keyboard('{Enter}')
      },
    ],
  ])('is on the save button after %s, while it runs and after a refusal', async (_name, press) => {
    const { answer, routes } = slowPatch()
    const api = await edit({}, routes)
    await rename(api.user, 'Mine')
    await press(api.user)
    await waitFor(() => expect(api.count(PATCH)).toBe(1))
    expect(document.activeElement).toBe(saving())
    await act(async () => answer.resolve(problem(503, 'desk_unconfigured')))
    expect(document.activeElement).toBe(save())
  })

  it('goes to the field the server refuses', async () => {
    const api = await edit({}, { [PATCH]: () => problem(400, 'validation_failed', {}, { field: 'title' }) })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await screen.findByText(newTicket.titleRequired)
    expect(document.activeElement).toBe(titleBox())
  })

  it.each([
    ['Keep editing', newTicket.keepEditing],
    ['Save anyway', t.saveAnyway],
  ])('comes back to the save button from “changed meanwhile” answered %s', async (_name, choice) => {
    const { answer, routes } = slowPatch()
    const api = await edit({}, routes)
    await rename(api.user, 'Mine')
    api.server.ticket = { ...api.server.ticket, title: 'Theirs' }
    await api.user.type(titleBox(), '{Enter}')
    const dialog = await screen.findByRole('alertdialog', { name: t.changedTitle })
    await api.user.click(within(dialog).getByRole('button', { name: choice }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(document.activeElement).toBe(choice === t.saveAnyway ? saving() : save())
    answer.resolve(problem(503, 'desk_unconfigured'))
  })
})

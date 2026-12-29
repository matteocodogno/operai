// @vitest-environment jsdom
/**
 * The edit form's decisions (design § S7): what counts as unsaved work, what Cancel and "Show the ticket" read
 * again, the check of the 20 files before a save, what a refused save says was done, and the download.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDownload } from '../lib/download'
import { catalogs } from '../strings'
import { ADD, attach, edit, editButton, insertPicture, PATCH, READ, save, TICKET } from '../test-support/editTicket'
import { deferred, editorOf, textFile, titleBox, write } from '../test-support/newTicket'
import { problem, reply, signedOut } from '../test-support/portal'
import { file } from '../test-support/tickets'

vi.mock('../lib/download', async (original) => ({
  ...(await original<typeof import('../lib/download')>()),
  openDownload: vi.fn(),
}))

const t = catalogs.en.editTicket
const tickets = catalogs.en.tickets
const newTicket = catalogs.en.newTicket

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
  vi.mocked(openDownload).mockClear()
})

type Page = Awaited<ReturnType<typeof edit>>
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const png = () => new File(['abc'], 'back.png', { type: 'image/png' })
const rename = async (user: Page['user'], to: string) => {
  await user.clear(titleBox())
  await user.type(titleBox(), to)
}
const question = () => screen.queryByRole('alertdialog', { name: newTicket.discardTitle })
const cancel = (user: Page['user']) => user.click(button(newTicket.cancel))
const cancelAndDiscard = async (user: Page['user']) => {
  await cancel(user)
  await user.click(within(question()!).getByRole('button', { name: newTicket.discard }))
}
const removable = (id: string, name: string) => file({ id, name, removable: true })
const stored = (count: number) => Array.from({ length: count }, (_, n) => removable(`f-${n}`, `${n}.log`))
const cut = () => new TypeError('cut')
const notOpen = () => problem(409, 'ticket_not_open')

describe('what counts as unsaved work', () => {
  it.each([
    ['only the text', () => write(' More.')],
    ['only a chosen file', () => attach(textFile('more.txt'))],
    ['only a removal', () => fireEvent.click(button('Remove export.log'))],
  ])('asks before Cancel throws away %s', async (_name, change) => {
    const api = await edit({ files: [removable('file-log', 'export.log')] })
    change()
    await cancel(api.user)
    expect(question()).toBeTruthy()
  })

  it('does not ask when the text was typed and taken back', async () => {
    const api = await edit()
    write('x')
    act(() => {
      editorOf().commands.undo()
    })
    await cancel(api.user)
    expect(question()).toBeNull()
    expect(await editButton()).toBeTruthy()
  })
})

describe('what Cancel reads again', () => {
  it.each([
    [
      'a title whose answer was lost',
      { [PATCH]: cut },
      async (api: Page) => rename(api.user, 'Mine'),
      t.unconfirmed,
    ],
    ['a text whose answer was lost', { [PATCH]: cut }, async () => write(' More.'), t.unconfirmed],
    [
      'a removal before a refusal',
      { [`DELETE ${TICKET}/files/file-log`]: notOpen },
      async (api: Page) => api.user.click(button('Remove export.log')),
      t.notSaved,
    ],
    ['an addition before a refusal', { [ADD]: notOpen }, async () => attach(textFile('more.txt')), t.notSaved],
  ] as const)('reads the ticket after %s, which may have been written', async (_name, routes, change, said) => {
    const api = await edit({ files: [removable('file-log', 'export.log')] }, routes)
    await change(api)
    await api.user.click(save())
    await screen.findByText(said)
    const reads = api.count(READ)
    api.server.ticket = { ...api.server.ticket, title: 'As the server has it' }
    await cancelAndDiscard(api.user)
    expect(await screen.findByRole('heading', { level: 2, name: 'As the server has it' })).toBeTruthy()
    expect(api.count(READ)).toBe(reads + 1)
  })

  it('reads it when the save is still on its way', async () => {
    const answer = deferred()
    const api = await edit({}, { [PATCH]: () => answer.promise as Promise<Response> })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await waitFor(() => expect(api.count(PATCH)).toBe(1))
    const reads = api.count(READ)
    await cancelAndDiscard(api.user)
    await waitFor(() => expect(api.count(READ)).toBe(reads + 1))
  })

  it('says nothing of a save that lands after the guest discarded the form', async () => {
    const answer = deferred()
    const api = await edit({}, { [PATCH]: () => answer.promise as Promise<Response> })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await waitFor(() => expect(api.count(PATCH)).toBe(1))
    await cancelAndDiscard(api.user)
    await editButton()
    await act(async () => answer.resolve(reply(200, api.server.ticket)))
    expect(screen.queryByText(t.saved)).toBeNull()
  })

  it('reads nothing when the only press wrote nothing', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.server.ticket = { ...api.server.ticket, state: 'in_progress', editable: false }
    await api.user.click(save())
    await screen.findByText(t.notSaved)
    const reads = api.count(READ)
    await cancelAndDiscard(api.user)
    await editButton()
    expect(api.count(READ)).toBe(reads)
  })
})

describe('the 20 files are counted again at Save (design § S7)', () => {
  const five = () => Array.from({ length: 5 }, (_, i) => textFile(`new-${i}.txt`))

  it('saves a ticket brought to exactly 20, chosen one by one', async () => {
    const api = await edit({ files: stored(15) })
    five().forEach((one) => attach(one))
    expect(screen.queryByText(newTicket.tooManyFiles(20))).toBeNull()
    await api.user.click(save())
    await screen.findByText(t.saved)
    expect(api.count(ADD)).toBe(5)
  })

  it('writes nothing when a picture brought back makes 21', async () => {
    const api = await edit({ files: stored(15) })
    await insertPicture(png())
    const picture = editorOf().getJSON().content!.find((node) => node.type === 'image')!
    act(() => {
      editorOf().commands.deleteRange({ from: 0, to: editorOf().state.doc.content.size })
    })
    attach(...five())
    act(() => {
      editorOf().commands.insertContent(picture)
    })
    await api.user.click(save())
    expect(screen.getByText(newTicket.tooManyFiles(20))).toBeTruthy()
    expect(document.activeElement).toBe(button(newTicket.attachments.add))
    expect(api.writes()).toEqual([])
    expect(api.count(READ)).toBe(1)
  })

  it('counts a picture put in the text while the guest is still choosing', async () => {
    await edit({ files: stored(19) })
    await insertPicture(png())
    attach(textFile('over.txt'))
    expect(screen.getByText(newTicket.tooManyFiles(20))).toBeTruthy()
    expect(screen.queryByText('over.txt')).toBeNull()
  })
})

describe('a refused save says what it had already done', () => {
  it('names every file removed and added before the refusal', async () => {
    const api = await edit(
      { files: [removable('f-1', 'one.log'), removable('f-2', 'two.log')] },
      { [PATCH]: notOpen },
    )
    await rename(api.user, 'Mine')
    await api.user.click(button('Remove one.log'))
    await api.user.click(button('Remove two.log'))
    attach(textFile('a.txt'), textFile('b.txt'))
    await api.user.click(save())
    expect(await screen.findByText(t.partlyNotSaved)).toBeTruthy()
    expect(screen.getByText(t.alreadyRemoved('one.log, two.log'))).toBeTruthy()
    expect(screen.getByText(t.alreadyAdded('a.txt, b.txt'))).toBeTruthy()
  })

  it('says "some of your changes" when all it did was add', async () => {
    const api = await edit({}, { [PATCH]: notOpen })
    await rename(api.user, 'Mine')
    attach(textFile('a.txt'))
    await api.user.click(save())
    expect(await screen.findByText(t.partlyNotSaved)).toBeTruthy()
    expect(screen.queryByText(/Already removed/)).toBeNull()
  })

  it('names nothing when nothing was done, and says the ticket is done when it is', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.server.ticket = { ...api.server.ticket, state: 'done', editable: false }
    await api.user.click(save())
    expect(await screen.findByText(t.notSaved)).toBeTruthy()
    expect(screen.getByText(tickets.why.done)).toBeTruthy()
    expect(screen.queryByText(/Already (added|removed)/)).toBeNull()
  })

  it('reads the ticket anew for "Show the ticket" when the refusal came with none', async () => {
    const api = await edit({}, { [PATCH]: notOpen })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await screen.findByText(t.notSaved)
    api.server.ticket = { ...api.server.ticket, state: 'in_progress', editable: false }
    await api.user.click(button(t.showTicket))
    expect(await screen.findByText(tickets.why.started)).toBeTruthy()
    expect(screen.queryByRole('button', { name: t.edit })).toBeNull()
  })

  it.each([
    ['project_not_open', 1],
    ['ticket_not_open', 0],
  ])('asks `/me` again after %s: %i more read', async (code, more) => {
    const api = await edit({}, { [PATCH]: () => problem(409, code) })
    await waitFor(() => expect(api.count('GET /me')).toBeGreaterThan(1))
    const reads = api.count('GET /me')
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await screen.findByText(t.notSaved)
    expect(api.count('GET /me')).toBe(reads + more)
  })
})

describe('what is said above the buttons', () => {
  it('nothing about an unconfirmed save after Keep editing', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.server.ticket = { ...api.server.ticket, title: 'Theirs' }
    await api.user.click(save())
    await api.user.click(await screen.findByRole('button', { name: newTicket.keepEditing }))
    await screen.findByRole('button', { name: t.save })
    expect(screen.queryByText(t.unconfirmed)).toBeNull()
  })

  it('nor under the dialog of a session that ended', async () => {
    const api = await edit()
    await rename(api.user, 'Mine')
    api.routes[READ] = signedOut
    await api.user.click(save())
    await screen.findByRole('dialog', { name: catalogs.en.session.againTitle })
    await waitFor(() => expect(screen.queryByRole('button', { name: t.saving })).toBeNull())
    expect(screen.queryByText(t.unconfirmed)).toBeNull()
  })

  it('takes the last one away at the next press', async () => {
    const api = await edit({}, { [PATCH]: () => problem(503, 'desk_unconfigured') })
    await rename(api.user, 'Mine')
    await api.user.click(save())
    await screen.findByText(t.unconfigured)
    api.routes[PATCH] = problem(400, 'validation_failed', {}, { field: 'description' })
    write(' More.')
    await api.user.click(save())
    await screen.findByText(newTicket.descriptionRefused)
    expect(screen.queryByText(t.unconfigured)).toBeNull()

    api.routes[PATCH] = problem(503, 'desk_unconfigured')
    await api.user.click(save())
    await screen.findByText(t.unconfigured)
    expect(screen.queryByText(newTicket.descriptionRefused)).toBeNull()
  })
})

describe('the checks before anything is asked', () => {
  it('refuses a title of spaces', async () => {
    const api = await edit()
    await rename(api.user, '   ')
    await api.user.click(save())
    expect(screen.getByText(newTicket.titleRequired)).toBeTruthy()
    expect(api.count(READ)).toBe(1)
  })

  it('refuses a description that is too long', async () => {
    const api = await edit()
    write('a'.repeat(128 * 1024))
    await api.user.click(save())
    expect(screen.getByText(newTicket.descriptionTooLong)).toBeTruthy()
    expect(api.count(READ)).toBe(1)
  })

  it('keeps the browser from submitting the page itself, which would lose what was typed', async () => {
    await edit()
    let handled = false
    await act(async () => {
      handled = !fireEvent.submit(titleBox().closest('form')!)
    })
    expect(handled).toBe(true)
  })
})

describe('a field’s error goes when that field is mended', () => {
  it('the title’s stays while the text is written, and goes as the title is typed', async () => {
    const api = await edit()
    await api.user.clear(titleBox())
    await api.user.click(save())
    write(' More.')
    expect(screen.getByText(newTicket.titleRequired)).toBeTruthy()
    await api.user.type(titleBox(), 'x')
    expect(screen.queryByText(newTicket.titleRequired)).toBeNull()
  })

  it('the description’s stays while the title is typed, and goes as the text is changed', async () => {
    const api = await edit({}, { [PATCH]: () => problem(400, 'validation_failed', {}, { field: 'description' }) })
    write(' More.')
    await api.user.click(save())
    await screen.findByText(newTicket.descriptionRefused)
    await api.user.type(titleBox(), 'x')
    expect(screen.getByText(newTicket.descriptionRefused)).toBeTruthy()
    write(' Again.')
    expect(screen.queryByText(newTicket.descriptionRefused)).toBeNull()
  })
})

describe('downloading a stored file from the form', () => {
  const LINK = 'https://bucket.test/export.log'
  const urlRoute = `GET ${TICKET}/files/file-log/url`
  const link = () => reply(200, { url: LINK, expiresAt: '2030-01-01T00:00:00.000Z' })
  const download = () => button(tickets.files.download('export.log'))

  it('opens the address it was given, and takes an earlier failure away', async () => {
    const api = await edit({ files: [file()] })
    api.routes[urlRoute] = reply(500)
    await api.user.click(download())
    await screen.findByText(tickets.files.downloadFailed('export.log'))
    expect(openDownload).not.toHaveBeenCalled()
    api.routes[urlRoute] = link
    await api.user.click(download())
    await waitFor(() => expect(openDownload).toHaveBeenCalledWith(LINK))
    expect(screen.queryByText(tickets.files.downloadFailed('export.log'))).toBeNull()
  })

  it('starts nothing once the guest has left the form', async () => {
    const answer = deferred()
    const api = await edit({ files: [file()] })
    api.routes[urlRoute] = () => answer.promise as Promise<Response>
    await api.user.click(download())
    await cancel(api.user)
    await editButton()
    await act(async () => answer.resolve(link()))
    expect(openDownload).not.toHaveBeenCalled()
  })
})

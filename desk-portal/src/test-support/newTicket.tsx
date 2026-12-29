/** The new ticket page under test: projects-api and the bucket answered, the form filled as a guest fills it. */
/* eslint-disable react-refresh/only-export-components -- a test helper, never hot reloaded */
import type { Editor } from '@tiptap/core'
import { act, fireEvent, screen } from '@testing-library/react'
import { vi } from 'vitest'
import type { PortalFile } from '../lib/types'
import { catalogs } from '../strings'
import { deferred, fakeApi, renderPortal, reply, signedIn, type Reply } from './portal'
import { ticket } from './tickets'

// jsdom has no layout, and the editor asks for one when it scrolls its caret into view.
const noRects = () => [] as unknown as DOMRectList
Object.assign(Text.prototype, { getClientRects: noRects })
Object.assign(Range.prototype, { getClientRects: noRects, getBoundingClientRect: () => new DOMRect() })

export const CREATE = 'POST /desks/desk-acme/tickets'
export const BUCKET = 'POST /bucket'
export const ADDRESS = '/d/desk-acme/new'

type NewTicketBody = {
  ticketId: string
  title: string
  description?: unknown
  files?: { fileId: string; kind: 'image' | 'attachment'; name: string; type: string; size: number }[]
}

export const upload = (fileId: string) => ({
  fileId,
  url: 'https://bucket.test/portal/v1/bucket',
  fields: { key: `tickets/${fileId}`, policy: 'p' },
  expiresAt: '2030-01-01T00:00:00.000Z',
})

export const stored = (declared: { fileId: string; kind: 'image' | 'attachment'; name: string }): PortalFile => ({
  id: declared.fileId,
  kind: declared.kind,
  name: declared.name,
  type: declared.kind === 'image' ? 'image/png' : 'text/plain',
  size: 3,
  uploadedAt: '2026-12-01T10:00:00.000Z',
  removable: false,
})

export const bodyOf = (call: { body: unknown }) => call.body as NewTicketBody

/**
 * A projects-api that creates what it is asked for and takes every file. The routes of one ticket exist only once
 * its id is known, so they are added as the ticket is created; `arrived` holds what was confirmed.
 */
export function desk(routes: Parameters<typeof fakeApi>[0] = {}) {
  const arrived: PortalFile[] = []
  const api = fakeApi({ 'GET /me': signedIn(), [BUCKET]: reply(204), ...routes })
  const addTicket = (body: NewTicketBody) => {
    const path = `/desks/desk-acme/tickets/${body.ticketId}`
    const theirs = () => ticket({ id: body.ticketId, title: body.title, mine: true, editable: true, files: arrived })
    api.routes[`GET ${path}`] ??= () => reply(200, theirs())
    for (const file of body.files ?? []) {
      api.routes[`POST ${path}/files/${file.fileId}/confirm`] ??= () => {
        arrived.push(stored(file))
        return reply(200, stored(file))
      }
      api.routes[`POST ${path}/files/${file.fileId}/upload`] ??= () => reply(200, upload(file.fileId))
      api.routes[`GET ${path}/files/${file.fileId}/url`] ??= reply(200, {
        url: 'https://bucket.test/picture',
        expiresAt: '2030-01-01T00:00:00.000Z',
      })
    }
    return theirs()
  }
  api.routes[CREATE] ??= (body) => {
    const created = body as NewTicketBody
    const answer = addTicket(created)
    return reply(201, { ticket: answer, uploads: (created.files ?? []).map((file) => upload(file.fileId)) })
  }
  return { ...api, arrived, addTicket }
}

/** jsdom has no `blob:` URLs: each call gets its own. */
export function stubBlobs() {
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => {}
  let blobs = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:local-${++blobs}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
}

export async function openForm(address = ADDRESS) {
  stubBlobs()
  const page = renderPortal(address)
  await screen.findByRole('textbox', { name: 'Title' })
  return page
}
export const titleBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' })
export const editorBox = () => screen.getByRole('textbox', { name: 'Description' })
export const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })

/** jsdom cannot type into a contenteditable: the text goes through the editor's own commands. */
export function write(content: string | object) {
  const { editor } = editorBox() as HTMLElement & { editor: Editor }
  act(() => {
    editor.commands.insertContent(content)
  })
}

export const textFile = (name = 'log.txt', type = 'text/plain', size = 3) => {
  const file = new File(['abc'], name, { type })
  if (size !== 3) Object.defineProperty(file, 'size', { value: size })
  return file
}

const input = (testId: string) => screen.getByTestId<HTMLInputElement>(testId)
export const attach = (...files: File[]) => fireEvent.change(input('new-ticket-files-input'), { target: { files } })
export const insertPicture = async (...files: File[]) => {
  fireEvent.change(input('new-ticket-image-input'), { target: { files } })
  await act(async () => {})
}

/** A form with a title and a text, ready to send. */
export async function filled(routes: Parameters<typeof desk>[0] = {}) {
  const api = desk(routes)
  const page = await openForm()
  await page.user.type(titleBox(), '  The export fails ')
  write('It stops at 80%.')
  return { api, ...page }
}

export const sendButton = () => button(catalogs.en.newTicket.send)
export const creations = (api: ReturnType<typeof desk>) =>
  api.calls.filter((call) => call.request === CREATE).map(bodyOf)

/** The editor itself, for what a guest does with the keyboard and jsdom cannot: undo, cut and paste. */
export const editorOf = () => (editorBox() as HTMLElement & { editor: Editor }).editor

export { deferred, reply, type Reply }

/** The edit form under test: one ticket the test's projects-api holds, changes and takes files for. */
import type { Editor } from '@tiptap/core'
import { act, fireEvent, screen } from '@testing-library/react'
import type { PortalFile, PortalTicket } from '../lib/types'
import { ACME, fakeApi, renderPortal, reply, signedIn } from './portal'
import { bodyOf, BUCKET, editorBox, stored, stubBlobs, upload } from './newTicket'
import { ticket } from './tickets'
import { catalogs } from '../strings'

export const TICKET = `/desks/${ACME.id}/tickets/tk-1`
export const READ = `GET ${TICKET}`
export const PATCH = `PATCH ${TICKET}`
export const ADD = `POST ${TICKET}/files`
export const AT = `/d/${ACME.id}/t/tk-1`

type Declared = ReturnType<typeof bodyOf> extends { files?: (infer F)[] } ? F : never
type Change = { title?: string; description?: unknown }

export const paragraph = (text?: string) => ({
  type: 'paragraph',
  ...(text !== undefined && { content: [{ type: 'text', text }] }),
})
export const doc = (...content: unknown[]) => ({ type: 'doc', content }) as never

/**
 * `server.ticket` is what a read answers; a test changes it to play a colleague. `declared` holds what each add
 * asked for; an added file is on the ticket once confirmed, as the real route does.
 */
export function held(over: Partial<PortalTicket> = {}, routes: Parameters<typeof fakeApi>[0] = {}) {
  const server = { ticket: ticket({ mine: true, editable: true, ...over }) }
  const declared: Declared[] = []
  const api = fakeApi({
    'GET /me': signedIn(),
    [READ]: () => reply(200, server.ticket),
    [PATCH]: (body) => {
      server.ticket = { ...server.ticket, ...(body as Partial<PortalTicket>) }
      return reply(200, server.ticket)
    },
    [ADD]: (body) => {
      const file = body as Declared
      declared.push(file)
      api.routes[`POST ${TICKET}/files/${file.fileId}/confirm`] ??= () => {
        const kept: PortalFile = { ...stored(file), removable: true }
        server.ticket = { ...server.ticket, files: [...server.ticket.files, kept] }
        return reply(200, kept)
      }
      api.routes[`GET ${TICKET}/files/${file.fileId}/url`] ??= url
      return reply(201, upload(file.fileId))
    },
    [BUCKET]: reply(204),
    ...routes,
  })
  for (const file of server.ticket.files) {
    api.routes[`GET ${TICKET}/files/${file.id}/url`] ??= url
    api.routes[`DELETE ${TICKET}/files/${file.id}`] ??= () => {
      server.ticket = { ...server.ticket, files: server.ticket.files.filter((kept) => kept.id !== file.id) }
      return reply(204)
    }
  }
  const writes = () => api.calls.filter((call) => !call.request.startsWith('GET '))
  const patches = () => api.calls.filter((call) => call.request === PATCH).map((call) => call.body as Change)
  return { ...api, server, declared, writes, patches }
}

const url = () => reply(200, { url: 'https://bucket.test/picture', expiresAt: '2030-01-01T00:00:00.000Z' })

const t = catalogs.en.editTicket

/** The ticket's page with **Edit** pressed. */
export async function edit(
  over?: Partial<PortalTicket>,
  routes?: Parameters<typeof fakeApi>[0],
  { browser = false } = {},
) {
  const api = held(over, routes)
  stubBlobs()
  const page = renderPortal(AT, { browser })
  await page.user.click(await editButton())
  return { ...api, ...page }
}

export const editButton = () => screen.findByRole('button', { name: t.edit })
export const save = () => screen.getByRole<HTMLButtonElement>('button', { name: t.save })
export const fileInput = (kind: 'files' | 'image') => screen.getByTestId<HTMLInputElement>(`edit-ticket-${kind}-input`)
export const attach = (...files: File[]) => fireEvent.change(fileInput('files'), { target: { files } })
export const insertPicture = async (...files: File[]) => {
  fireEvent.change(fileInput('image'), { target: { files } })
  await act(async () => {})
}
/** The whole text is taken away. */
export function emptyText() {
  const { editor } = editorBox() as HTMLElement & { editor: Editor }
  act(() => {
    editor.chain().selectAll().deleteSelection().run()
  })
}

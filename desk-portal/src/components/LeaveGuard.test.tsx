// @vitest-environment jsdom
/** "Discard your changes?" (design § Leaving with unsaved content): what becomes of the question while it is open. */
import { act, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import {
  ADDRESS,
  attach,
  BUCKET,
  CREATE,
  deferred,
  desk,
  filled,
  reply,
  sendButton,
  stubBlobs,
  textFile,
} from '../test-support/newTicket'
import { frameHeader, renderPortal } from '../test-support/portal'

const t = catalogs.en.newTicket

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
})

const question = () => screen.queryByRole('alertdialog', { name: t.discardTitle })
const back = () => screen.getByRole('link', { name: catalogs.en.tickets.back })

/** The creation is on its way, and the guest has pressed the way back: the question is open. */
async function leavingDuringSend(files: string[] = [], routes: Parameters<typeof desk>[0] = {}) {
  const answer = deferred()
  const page = await filled(routes)
  const create = page.api.routes[CREATE] as (body: unknown, url: URL) => Response
  let created: Response
  let path = ''
  page.api.routes[CREATE] = (body, url) => {
    created = create(body, url)
    path = `/d/desk-acme/t/${(body as { ticketId: string }).ticketId}`
    return answer.promise
  }
  attach(...files.map((name) => textFile(name)))
  await page.user.click(sendButton())
  await page.user.click(back())
  expect(question()).toBeTruthy()
  const arrive = () => act(async () => answer.resolve(created))
  return { ...page, arrive, ticketPage: () => path }
}

it('withdraws the question once nothing is unsaved, and leaves the guest on their ticket', async () => {
  const { router, arrive, ticketPage } = await leavingDuringSend()
  await arrive()
  await screen.findByText(t.sent)
  await waitFor(() => expect(question()).toBeNull())
  expect(router.state.location.pathname).toBe(ticketPage())
})

it('keeps the question while files still hold the page, and Discard then leaves', async () => {
  const upload = deferred()
  const { user, router, arrive } = await leavingDuringSend(['a.txt'], { [BUCKET]: () => upload.promise })
  await arrive()
  await screen.findByText(t.uploading(1, 1))
  expect(question()).toBeTruthy()
  await user.click(within(question()!).getByRole('button', { name: t.discard }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/d/desk-acme'))
})

it('does not take a second question for a yes to the first: Back over an open sign-out question', async () => {
  const api = desk({ 'POST /sign-out': reply(204) })
  stubBlobs()
  const { user, router } = renderPortal('/d/desk-acme', { browser: true })
  await user.click(await screen.findByRole('link', { name: catalogs.en.tickets.newTicket }))
  await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'x')
  await user.click(within(frameHeader()).getByRole('button', { name: catalogs.en.frame.signOut }))
  expect(question()).toBeTruthy()
  act(() => window.history.back())
  await act(() => new Promise((done) => setTimeout(done, 50)))
  expect(api.count('POST /sign-out')).toBe(0)
  await user.click(within(question()!).getByRole('button', { name: t.keepEditing }))
  await waitFor(() => expect(window.location.pathname).toBe(ADDRESS))
  expect(api.count('POST /sign-out')).toBe(0)
  router.history.destroy()
})

it('does not ask for a move that stays on the same page', async () => {
  const { router } = await filled()
  await act(() => router.navigate({ to: '/d/$deskId/new', params: { deskId: 'desk-acme' }, hash: 'below' }))
  expect(router.state.location.hash).toBe('below')
  expect(question()).toBeNull()
})

/** The portal as main.tsx builds it, at a given address, with projects-api answered by the test. */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import { LocaleProvider } from '../components/LocaleProvider'
import { SessionProvider } from '../components/SessionProvider'
import type { Me, PortalDesk } from '../lib/types'
import { createPortalRouter } from '../router'

export type Reply = Response | Error
const NO_TICKETS = { items: [], nextCursor: null }
/** What `GET /title` answers where a test says nothing else. */
const TITLE = { title: 'Service desk WellD' }
type Handler = Reply | ((body: unknown, url: URL) => Reply | Promise<Reply>)

export const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers })

export const problem = (status: number, code: string, headers?: Record<string, string>, extra: object = {}) =>
  reply(status, { code, ...extra }, headers)

export const ACME: PortalDesk = { id: 'desk-acme', name: 'Acme portal', acceptsTickets: true }
export const BETA: PortalDesk = { id: 'desk-beta', name: 'Beta app', acceptsTickets: true }
export const me = (...desks: PortalDesk[]): Me => ({
  email: 'ann@client.example',
  desks: desks.length ? desks : [ACME],
})

export const signedIn =
  (...desks: PortalDesk[]) =>
  () =>
    reply(200, me(...desks))
export const signedOut = () => problem(401, 'sign_in_required')

/**
 * `routes` is keyed `METHOD /path` (after `/portal/v1`) and may be changed while the test runs: that is how a
 * session ends or a desk closes. A request with no entry fails the test by name, save two that every screen makes:
 * a desk's tickets are an empty list and the default title is the built-in one unless the test says otherwise.
 */
export function fakeApi(routes: Record<string, Handler>) {
  const calls: { request: string; search?: string; body: unknown }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input))
      const request = `${init?.method ?? 'GET'} ${url.pathname.replace('/portal/v1', '')}`
      // A file sent to the bucket is not JSON: it is kept as it was posted.
      const body: unknown =
        typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body instanceof FormData ? init.body : undefined
      calls.push({ request, ...(url.search && { search: url.search }), body })
      const otherwise =
        request === 'GET /title'
          ? reply(200, TITLE)
          : /^GET \/desks\/[\w-]+\/tickets$/.test(request)
            ? reply(200, NO_TICKETS)
            : undefined
      const handler = routes[request] ?? otherwise
      if (!handler) throw new Error(`no fake answer for ${request}`)
      const answer = await (typeof handler === 'function'
        ? handler(body, url)
        : handler instanceof Response
          ? handler.clone()
          : handler)
      if (answer instanceof Error) throw answer
      return answer
    }),
  )
  return { routes, calls, count: (request: string) => calls.filter((call) => call.request === request).length }
}

/** An answer the test lets go when it chooses. */
export function deferred() {
  let resolve!: (answer: Reply) => void
  const promise = new Promise<Reply>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/**
 * The portal's own header. jsdom also calls a page's heading area (`ToolLayout`'s `<header>`, inside `<main>`) a
 * banner, which a browser does not.
 */
export const frameHeader = () => screen.getAllByRole('banner').find((header) => !header.closest('main'))!

/** The title in the portal's header, or `null` while it has none. */
export const headerTitle = () => frameHeader().querySelector('bdi')?.textContent ?? null

/** `browser`: the history of a real window, where Back and closing the tab can be stopped; a memory one cannot. */
export function renderPortal(address = '/', { browser = false } = {}) {
  // jsdom has no layout; the router asks to scroll on every navigation.
  vi.stubGlobal('scrollTo', () => {})
  if (browser) window.history.replaceState(null, '', address)
  const router = createPortalRouter(browser ? undefined : createMemoryHistory({ initialEntries: [address] }))
  const view = render(
    <LocaleProvider>
      <SessionProvider>
        <RouterProvider router={router} />
      </SessionProvider>
    </LocaleProvider>,
  )
  return { router, view, user: userEvent.setup() }
}

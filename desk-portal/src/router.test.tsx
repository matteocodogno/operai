// @vitest-environment jsdom
/**
 * AC-3.11: every page and every state of the portal shows a title and one link to wellD's privacy notice; AC-3.10:
 * no page shows an Operai navigation, name or link. A route added to the tree without a case here fails, so a later
 * page cannot be shipped without being held to both. Which title it is (US-10, design § Which title, when) is the
 * second half of the file.
 */
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from './components/LocaleProvider'
import { DeskShell } from './components/DeskShell'
import { SessionProvider } from './components/SessionProvider'
import { LOCALE_STORAGE_KEY } from './lib/locale'
import { createPortalRouter, rootOptions, routerDefaults } from './router'
import { catalogs } from './strings'
import type { PortalDesk } from './lib/types'
import {
  ACME,
  BETA,
  deferred,
  fakeApi,
  frameHeader,
  headerTitle,
  problem,
  renderPortal,
  reply,
  signedIn,
  signedOut,
} from './test-support/portal'
import { summary, ticket } from './test-support/tickets'

const PRIVACY = 'https://privacy.test/notice'
/** What the fake projects-api answers `GET /title` with. */
const DEFAULT = 'Service desk WellD'

/** For every route id of the tree: an address, who is there, and the page's heading once it is shown. */
type RouteCase = { address: string; me: () => Response; heading: (words: Words) => string; level?: 2 }
const ROUTE_CASES: Record<string, RouteCase> = {
  __root__: { address: '/', me: signedOut, heading: (words) => words.signIn.title },
  '/sign-in': { address: '/sign-in', me: signedOut, heading: (words) => words.signIn.title },
  '/guest': { address: `/d/${ACME.id}`, me: signedIn(ACME, BETA), heading: () => ACME.name },
  '/guest/': { address: '/', me: signedIn(), heading: () => ACME.name },
  '/guest/d/$deskId': { address: `/d/${BETA.id}`, me: signedIn(ACME, BETA), heading: () => BETA.name },
  '/guest/d/$deskId/new': {
    address: `/d/${ACME.id}/new`,
    me: signedIn(),
    heading: (words) => words.tickets.newTicket,
    level: 2,
  },
  '/guest/d/$deskId/t/$ticketId': {
    address: `/d/${ACME.id}/t/tk-1`,
    me: signedIn(),
    heading: () => 'The export fails',
    level: 2,
  },
}

/** What the desk pages read besides `/me`. */
const TICKETS = {
  [`GET /desks/${ACME.id}/tickets`]: () => reply(200, { items: [summary()], nextCursor: null }),
  [`GET /desks/${ACME.id}/tickets/tk-1`]: () => reply(200, ticket()),
}

// jsdom has no layout; the router asks to scroll on every navigation.
beforeEach(() => vi.stubGlobal('scrollTo', () => {}))

const history = (address: string) => createMemoryHistory({ initialEntries: [address] })

const mount = (router: ReactNode) =>
  render(
    <LocaleProvider>
      <SessionProvider>{router}</SessionProvider>
    </LocaleProvider>,
  )

const h1 = (name: string) => screen.findByRole('heading', { level: 1, name })
/** The portal at an address, with `/me` answered. */
const at = (address: string, me: () => Response) => () => {
  fakeApi({ 'GET /me': me, ...TICKETS })
  return <RouterProvider router={createPortalRouter(history(address))} />
}

/** A root as the portal builds it, with a page the portal does not have, to reach the states a page can be in. */
function withPage(page: { loader: () => unknown }) {
  const root = createRootRoute(rootOptions)
  const child = createRoute({
    getParentRoute: () => root,
    path: '/page',
    component: () => <p>page content</p>,
    ...page,
  })
  return createRouter({
    routeTree: root.addChildren([child]),
    history: history('/page'),
    ...routerDefaults,
    defaultPendingMs: 0,
  })
}

const failing = () => {
  throw new Error('secret-detail')
}

type Words = (typeof catalogs)['en']
/** `title`: what the header holds in that state; `null` only where design § Which title, when says none yet. */
type State = [name: string, open: () => ReactNode, shown: (words: Words) => unknown, title: string | null]

/** A state reached without asking who is there. */
const quiet = (open: () => ReactNode) => () => {
  fakeApi({ 'GET /me': signedOut })
  return open()
}

const STATES: State[] = [
  ...Object.entries(ROUTE_CASES).map<State>(([id, route]) => [
    `route ${id}`,
    at(route.address, route.me),
    (words) => screen.findByRole('heading', { level: route.level ?? 1, name: route.heading(words) }),
    DEFAULT,
  ]),
  [
    'an address that does not exist',
    quiet(() => <RouterProvider router={createPortalRouter(history('/no/such/page'))} />),
    (words) => h1(words.states.notFound),
    DEFAULT,
  ],
  ['no access to any desk', at('/', () => problem(403, 'no_desk')), (words) => h1(words.desks.noAccess), DEFAULT],
  ['a desk that is not the guest’s', at('/d/other', signedIn()), (words) => h1(words.desks.unavailable), DEFAULT],
  [
    'who is there cannot be read',
    at('/', () => problem(500, 'internal')),
    (words) => screen.findByText(words.states.loadFailed),
    DEFAULT,
  ],
  [
    'who is there is not known yet',
    () => {
      fakeApi({ 'GET /me': () => new Promise<Response>(() => {}) })
      return <RouterProvider router={createPortalRouter(history('/'))} />
    },
    (words) => screen.findByText(words.states.loading),
    null,
  ],
  [
    'signed in, with an address too long for the header',
    at('/', () => reply(200, { email: `${'a'.repeat(64)}@client.example`, desks: [ACME, BETA] })),
    () => h1(ACME.name),
    DEFAULT,
  ],
  [
    'a page that is loading',
    quiet(() => <RouterProvider router={withPage({ loader: () => new Promise(() => {}) })} />),
    (words) => screen.findByText(words.states.loading),
    DEFAULT,
  ],
  [
    'a page that failed',
    quiet(() => <RouterProvider router={withPage({ loader: failing })} />),
    (words) => screen.findByText(words.states.loadFailed),
    DEFAULT,
  ],
  [
    'the portal itself loading',
    quiet(() => {
      const root = createRootRoute({ ...rootOptions, loader: () => new Promise(() => {}) })
      const router = createRouter({ routeTree: root, history: history('/'), ...routerDefaults, defaultPendingMs: 0 })
      return <RouterProvider router={router} />
    }),
    (words) => screen.findByText(words.states.loading),
    DEFAULT,
  ],
  [
    'the portal itself failed',
    quiet(() => {
      const root = createRootRoute({ ...rootOptions, loader: failing })
      return <RouterProvider router={createRouter({ routeTree: root, history: history('/'), ...routerDefaults })} />
    }),
    (words) => screen.findByText(words.states.loadFailed),
    DEFAULT,
  ],
]

it('has a case for every route', () => {
  const router = createPortalRouter(history('/'))
  expect(Object.keys(router.routesById).sort()).toEqual(Object.keys(ROUTE_CASES).sort())
})

describe.each(['en', 'it'] as const)('in %s', (locale) => {
  const words = catalogs[locale]

  it.each(STATES)('%s shows the title, the privacy link and nothing of Operai', async (_name, open, shown, title) => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
    mount(open())

    await screen.findByRole('contentinfo')
    await shown(words)
    await waitFor(() => expect(headerTitle()).toBe(title))
    const privacy = within(screen.getByRole('contentinfo')).getByRole<HTMLAnchorElement>('link', {
      name: `${words.frame.privacyNotice} ${words.frame.opensInNewTab}`,
    })
    expect(privacy.getAttribute('href')).toBe(PRIVACY)
    expect(privacy.getAttribute('target')).toBe('_blank')
    expect(privacy.getAttribute('rel')).toBe('noreferrer')

    const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(links.filter((href) => href === PRIVACY)).toHaveLength(1)
    // Only the portal's own addresses.
    expect(
      links.filter(
        (href) =>
          href !== PRIVACY && !/^(\/|\/d\/[\w-]+(\?state=done|\/new|\/t\/[\w-]+)?|#portal-main)$/.test(href ?? ''),
      ),
    ).toEqual([])
    expect(document.body.textContent).not.toMatch(/operai|secret-detail/i)

    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByRole('banner').filter((element) => !element.closest('main'))).toHaveLength(1)
    expect(screen.getAllByRole('contentinfo')).toHaveLength(1)
  })
})

describe('the frame', () => {
  // A page that takes no focus of its own, so the order is the frame's.
  const plainPage = () => withPage({ loader: () => null })
  beforeEach(() => {
    fakeApi({ 'GET /me': signedOut })
  })

  it('is reached with the keyboard in the order skip link, language, privacy link', async () => {
    mount(<RouterProvider router={plainPage()} />)
    await screen.findByText('page content')
    const user = userEvent.setup()
    await user.tab()
    expect(document.activeElement?.textContent).toBe('Skip to content')
    await user.tab()
    expect(document.activeElement?.textContent).toBe('Italiano')
    await user.tab()
    expect(document.activeElement?.textContent).toContain('Privacy notice')
  })

  it('skips to the content without adding to the address', async () => {
    const router = plainPage()
    mount(<RouterProvider router={router} />)
    await userEvent.click(await screen.findByRole('link', { name: 'Skip to content' }))
    expect(document.activeElement).toBe(screen.getByRole('main'))
    expect(router.state.location.href).toBe('/page')
  })

  it('switches the language in place, naming the other one in its own language', async () => {
    mount(<RouterProvider router={plainPage()} />)
    const button = await screen.findByRole('button', { name: 'Italiano' })
    expect(button.getAttribute('lang')).toBe('it')

    await userEvent.click(button)

    expect(screen.getByRole('button', { name: 'English' }).getAttribute('lang')).toBe('en')
    expect(document.documentElement.lang).toBe('it')
    expect(screen.getByRole('link', { name: /Informativa sulla privacy/ })).toBeTruthy()
  })

  it('leads from an unknown address back to the desks, moving focus to the heading first', async () => {
    const router = createPortalRouter(history('/nowhere'))
    mount(<RouterProvider router={router} />)
    const heading = await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    const back = screen.getByRole('link', { name: 'Go to your desks' })
    expect(back.getAttribute('href')).toBe('/')
    await userEvent.click(back)
    // Signed out here, so the desks' address leads on to sign-in.
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
  })

  it('is reached in the order skip link, desk menu, language, sign out, for a guest with two desks', async () => {
    fakeApi({ 'GET /me': signedIn(ACME, BETA) })
    mount(<RouterProvider router={plainPage()} />)
    await screen.findByRole('button', { name: 'Sign out' })
    const user = userEvent.setup()
    const reached: (string | null | undefined)[] = []
    for (let step = 0; step < 4; step += 1) {
      await user.tab()
      reached.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent)
    }
    expect(reached).toEqual(['Skip to content', 'Change desk', 'Italiano', 'Sign out'])
  })

  it('tries a failed page again', async () => {
    let calls = 0
    mount(
      <RouterProvider
        router={withPage({
          loader: () => {
            calls += 1
            if (calls === 1) failing()
            return null
          },
        })}
      />,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('page content')).toBeTruthy()
  })
})

/**
 * US-10, design § Which title, when. Each desk has a title of its own, unlike its project's name, so that neither
 * can pass for the other.
 */
const HELP: PortalDesk = { ...ACME, title: 'Acme help' }
const SUPPORT: PortalDesk = { ...BETA, title: 'Beta support' }
const OWN = /Acme help|Beta support/

const restore = () =>
  act(async () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  })

/** Header and tab, together: `tab` is exact. */
async function titled(header: string | null, tab: string) {
  await waitFor(() => expect([headerTitle(), document.title]).toEqual([header, tab]))
}

/** No desk's own title is in the header or the tab. */
function noDeskTitle() {
  expect(frameHeader().textContent).not.toMatch(OWN)
  expect(document.title).not.toMatch(OWN)
}

const DESK_ADDRESSES = [
  `/d/${ACME.id}`,
  `/d/${ACME.id}?state=done`,
  `/d/${ACME.id}/new`,
  `/d/${ACME.id}/t/tk-1`,
  `/d/${ACME.id}/t/%20`,
]

describe.each(['en', 'it'] as const)('which title, when, in %s', (locale) => {
  const words = catalogs[locale]
  /** index.html's, which jsdom does not load. */
  const FROM_HTML = DEFAULT
  const screens = {
    signIn: words.signIn.title,
    tickets: words.desks.tabTitle,
    newTicket: words.tickets.newTicket,
    ticket: words.tickets.tabTitle,
  }

  beforeEach(() => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
    document.title = FROM_HTML
  })

  const portal = (address: string, routes: Parameters<typeof fakeApi>[0] = {}) => {
    const api = fakeApi({ 'GET /me': signedIn(HELP, SUPPORT), ...TICKETS, ...routes })
    return { api, ...renderPortal(address) }
  }

  it('sign-in: the server’s default, in the header and after the screen’s name in the tab (AC-10.1)', async () => {
    portal('/sign-in', { 'GET /me': signedOut, 'GET /title': reply(200, { title: 'Client care' }) })
    await h1(screens.signIn)
    await titled('Client care', `${screens.signIn} · Client care`)
  })

  it('sign-in, the code step: the same', async () => {
    const { user } = portal('/sign-in', { 'GET /me': signedOut, 'POST /sign-in/code': reply(202, { sent: true }) })
    await h1(screens.signIn)
    await user.type(screen.getByRole('textbox'), 'ann@client.example')
    await user.click(screen.getByRole('button', { name: words.signIn.sendCode }))
    await screen.findByRole('button', { name: words.signIn.submit })
    await titled(DEFAULT, `${screens.signIn} · ${DEFAULT}`)
  })

  it.each(['/', ...DESK_ADDRESSES])(
    'who is there not yet answered at %s: no title, and the tab as the HTML has it',
    async (address) => {
      const answer = deferred()
      const { api } = portal(address, {
        'GET /me': () => answer.promise as Promise<Response>,
        'GET /title': reply(200, { title: 'Client care' }),
      })
      await screen.findByText(words.states.loading)
      await waitFor(() => expect(api.count('GET /title')).toBe(1))
      // Past the moment the default is known.
      await act(async () => {})
      expect(headerTitle()).toBeNull()
      expect(document.title).toBe(FROM_HTML)
    },
  )

  it('/ on its way to the first desk goes from none to that desk’s, never the default', async () => {
    const seen: (string | null)[] = []
    // Cheap queries, and disconnected whatever happens: it runs on every change of the document.
    const observer = new MutationObserver(() => {
      const header = document.querySelector('header')
      if (header) seen.push(header.querySelector('bdi')?.textContent ?? null)
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    try {
      portal('/')
      await titled('Acme help', `${screens.tickets} · Acme help`)
    } finally {
      observer.disconnect()
    }
    expect([...new Set(seen)]).toEqual([null, 'Acme help'])
  })

  it.each([
    [`/d/${ACME.id}`, screens.tickets],
    [`/d/${ACME.id}?state=done`, screens.tickets],
    [`/d/${ACME.id}/new`, screens.newTicket],
    [`/d/${ACME.id}/t/tk-1`, screens.ticket],
    [`/d/${ACME.id}/t/%20`, screens.ticket],
  ])('a desk’s page %s: that desk’s title, in the header and the tab (AC-10.7)', async (address, name) => {
    portal(address)
    await titled('Acme help', `${name} · Acme help`)
    // The page and the desk menu still name the project.
    expect(screen.getByRole('heading', { level: 1, name: ACME.name })).toBeTruthy()
    expect(screen.getByRole('button', { name: words.frame.changeDeskCurrent(ACME.name) })).toBeTruthy()
  })

  it.each([
    ['its tickets cannot be shown', `/d/${ACME.id}`, problem(500, 'internal'), screens.tickets],
    ['a ticket is not available', `/d/${ACME.id}/t/tk-1`, problem(404, 'ticket_not_found'), screens.ticket],
    ['a ticket still loads', `/d/${ACME.id}/t/tk-1`, () => new Promise<Response>(() => {}), screens.ticket],
  ])('a desk’s page while %s keeps the desk’s title', async (_name, address, answer, name) => {
    portal(address, {
      [`GET /desks/${ACME.id}/tickets`]: answer,
      [`GET /desks/${ACME.id}/tickets/tk-1`]: answer,
    })
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    await titled('Acme help', `${name} · Acme help`)
  })

  it('moving to the other desk changes the title at once (AC-10.7)', async () => {
    const api = fakeApi({ 'GET /me': signedIn(HELP, SUPPORT) })
    const { user } = renderPortal(`/d/${ACME.id}`)
    await titled('Acme help', `${screens.tickets} · Acme help`)
    api.routes['GET /me'] = () => new Promise<Response>(() => {})
    await user.click(screen.getByRole('button', { name: words.frame.changeDeskCurrent(ACME.name) }))
    await user.click(screen.getByRole('menuitem', { name: BETA.name }))
    await titled('Beta support', `${screens.tickets} · Beta support`)
  })

  it.each([
    ['a desk that is not the guest’s', '/d/other', signedIn(HELP), words.desks.unavailable],
    ['no access to any desk', `/d/${ACME.id}`, () => problem(403, 'no_desk'), words.desks.noAccess],
    ['a page not found', '/no/such/page', signedIn(HELP), words.states.notFound],
    ['a page not found under a desk’s address', `/d/${ACME.id}/no-such-page`, signedIn(HELP), words.states.notFound],
  ])('%s: the default (AC-10.9)', async (_name, address, me, heading) => {
    portal(address, { 'GET /me': me })
    await h1(heading)
    await waitFor(() => expect(headerTitle()).toBe(DEFAULT))
    // «{screen} · {default}» or the default alone.
    expect(document.title.endsWith(DEFAULT)).toBe(true)
    noDeskTitle()
  })

  // No page of the portal stays like this: it stands for the moment between two of them.
  it('a desk’s title leaves with its page, also for a page that says nothing of a title', async () => {
    fakeApi({ 'GET /me': signedIn(HELP) })
    const root = createRootRoute(rootOptions)
    const desk = createRoute({
      getParentRoute: () => root,
      path: '/desk',
      component: () => <DeskShell deskId={ACME.id}>{() => null}</DeskShell>,
    })
    const bare = createRoute({ getParentRoute: () => root, path: '/bare', component: () => <p>bare page</p> })
    const router = createRouter({
      routeTree: root.addChildren([desk, bare]),
      history: history('/desk'),
      ...routerDefaults,
    })
    mount(<RouterProvider router={router as never} />)
    await titled('Acme help', 'Acme help')

    await act(() => router.navigate({ to: '/bare' as never }))

    await screen.findByText('bare page')
    await titled(null, DEFAULT)
  })

  it('a list of no desks: the default, with the page that says so', async () => {
    portal('/', { 'GET /me': reply(200, { email: 'ann@client.example', desks: [] }) })
    await h1(words.desks.noAccess)
    await titled(DEFAULT, DEFAULT)
  })

  it('a page that broke for a signed-in guest: the default (AC-10.9)', async () => {
    fakeApi({ 'GET /me': signedIn(HELP) })
    mount(<RouterProvider router={withPage({ loader: failing })} />)
    await screen.findByText(words.states.loadFailed)
    await titled(DEFAULT, DEFAULT)
    noDeskTitle()
  })

  it('a page not found, before who is there is answered: the default already', async () => {
    portal('/no/such/page', { 'GET /me': () => new Promise<Response>(() => {}) })
    await h1(words.states.notFound)
    await titled(DEFAULT, DEFAULT)
  })

  it('who is there cannot be read: the default', async () => {
    portal(`/d/${ACME.id}`, { 'GET /me': problem(500, 'internal') })
    await screen.findByText(words.states.loadFailed)
    await waitFor(() => expect(headerTitle()).toBe(DEFAULT))
    expect(document.title.endsWith(DEFAULT)).toBe(true)
    noDeskTitle()
  })

  it('from a desk to an address that does not exist: the desk’s title leaves with its page', async () => {
    const { router } = portal(`/d/${ACME.id}`)
    await titled('Acme help', `${screens.tickets} · Acme help`)
    await act(() => router.navigate({ to: `/d/${ACME.id}/no-such-page` as never }))
    await h1(words.states.notFound)
    await titled(DEFAULT, DEFAULT)
  })

  it.each([
    ['answers', signedIn(HELP, SUPPORT), 'Acme help'],
    ['ends the session', signedOut, DEFAULT],
    ['leaves no desk', () => problem(403, 'no_desk'), DEFAULT],
    ['cannot be read', () => problem(500, 'internal'), DEFAULT],
  ])(
    'a restored page holds no title and the default tab while asking, then /me %s (AC-10.11)',
    async (_name, me, after) => {
      const { api } = portal(`/d/${ACME.id}`)
      await titled('Acme help', `${screens.tickets} · Acme help`)
      const answer = deferred()
      api.routes['GET /me'] = () => answer.promise as Promise<Response>
      await restore()
      await titled(null, DEFAULT)
      noDeskTitle()
      await act(async () => answer.resolve(me()))
      await waitFor(() => expect(headerTitle()).toBe(after))
      if (after === DEFAULT) noDeskTitle()
      else expect(document.title).toBe(`${screens.tickets} · Acme help`)
    },
  )

  it('a restored sign-in page holds the default again once told there is still no session', async () => {
    const { api } = portal('/sign-in', { 'GET /me': signedOut })
    await h1(screens.signIn)
    await titled(DEFAULT, `${screens.signIn} · ${DEFAULT}`)
    await restore()
    await waitFor(() => expect(api.count('GET /me')).toBe(2))
    await titled(DEFAULT, `${screens.signIn} · ${DEFAULT}`)
  })

  it('after a sign-out neither header nor tab holds the desk’s title (AC-10.11)', async () => {
    const { user, router } = portal(`/d/${ACME.id}`, { 'POST /sign-out': reply(204) })
    await titled('Acme help', `${screens.tickets} · Acme help`)
    await user.click(screen.getByRole('button', { name: words.frame.signOut }))
    await h1(screens.signIn)
    await titled(DEFAULT, `${screens.signIn} · ${DEFAULT}`)
    noDeskTitle()
    // Back, to the desk's address.
    await act(() => router.navigate({ to: '/d/$deskId', params: { deskId: ACME.id }, search: {} }))
    await h1(screens.signIn)
    noDeskTitle()
  })

  it.each(DESK_ADDRESSES)('signed out at %s: the default (AC-10.11)', async (address) => {
    portal(address, { 'GET /me': signedOut })
    await h1(screens.signIn)
    await titled(DEFAULT, `${screens.signIn} · ${DEFAULT}`)
    noDeskTitle()
  })

  it('a session that ends over a form keeps the desk’s title while signing in again', async () => {
    const api = fakeApi({
      'GET /me': signedIn(HELP),
      [`POST /desks/${ACME.id}/tickets`]: problem(401, 'sign_in_required'),
    })
    const { user } = renderPortal(`/d/${ACME.id}/new`)
    await titled('Acme help', `${screens.newTicket} · Acme help`)
    await user.type(screen.getByRole('textbox', { name: words.newTicket.title }), 'Kept')
    await user.click(screen.getByRole('button', { name: words.newTicket.send }))
    await screen.findByRole('dialog')
    expect(api.count(`POST /desks/${ACME.id}/tickets`)).toBe(1)
    await titled('Acme help', `${screens.newTicket} · Acme help`)
  })

  it('a later /me that fails with the page on show changes nothing', async () => {
    const { api } = portal(`/d/${ACME.id}`, {
      [`GET /desks/${ACME.id}/tickets`]: () => reply(200, { items: [], nextCursor: null }),
    })
    await titled('Acme help', `${screens.tickets} · Acme help`)
    api.routes['GET /me'] = problem(500, 'internal')
    await act(async () => screen.getByRole('link', { name: words.tickets.done }).click())
    await screen.findByText(words.states.loadFailed)
    await titled('Acme help', `${screens.tickets} · Acme help`)
  })

  it('the same desk title stands in both languages, and as text only (AC-10.3, AC-10.4)', async () => {
    const written = '<b>x</b> https://x.test'
    portal(`/d/${ACME.id}`, { 'GET /me': signedIn({ ...ACME, title: written }) })
    await titled(written, `${screens.tickets} · ${written}`)
    const title = frameHeader().querySelector('bdi')!
    expect(title.children).toHaveLength(0)
    expect(title.closest('a, h1, h2, [aria-live]')).toBeNull()
    expect(title.parentElement!.getAttribute('translate')).toBe('no')
    // Never cut, and able to break inside a word.
    expect(title.parentElement!.className).toContain('wrap-anywhere')
    expect(title.parentElement!.className).not.toMatch(/truncate|clamp|nowrap/)
  })

  it('a desk that an older server lists without a title shows the default', async () => {
    portal(`/d/${ACME.id}`, {
      'GET /me': signedIn(ACME),
      'GET /title': problem(404, 'not_found'),
    })
    await titled(DEFAULT, `${screens.tickets} · ${DEFAULT}`)
  })
})

describe('asking for the default title', () => {
  beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

  it('holds no title while /title is slow, keeping the line, and the built-in one after 5 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fakeApi({ 'GET /me': signedOut, 'GET /title': () => new Promise<Response>(() => {}) })
      document.title = 'as the HTML has it'
      renderPortal('/sign-in')
      await h1('Sign in')
      expect(headerTitle()).toBeNull()
      expect(document.title).toBe('as the HTML has it')
      expect(frameHeader().querySelector('[translate="no"]')!.className).toContain('min-h-6')
      await act(() => vi.advanceTimersByTimeAsync(5000))
      await titled(DEFAULT, `Sign in · ${DEFAULT}`)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['fails', new TypeError('offline')],
    ['is not there (404)', problem(404, 'not_found')],
  ])('shows the built-in one when /title %s, and asks again with the next /me', async (_name, answer) => {
    const api = fakeApi({ 'GET /me': signedIn(ACME), 'GET /title': answer })
    const { user } = renderPortal(`/d/${ACME.id}`)
    await titled(DEFAULT, `Tickets · ${DEFAULT}`)
    api.routes['GET /title'] = reply(200, { title: 'Client care' })
    await user.click(screen.getByRole('link', { name: 'Done' }))
    await titled('Client care', 'Tickets · Client care')
  })

  it('asks once when answered, however often /me is read', async () => {
    const api = fakeApi({ 'GET /me': signedIn(ACME) })
    const { user } = renderPortal(`/d/${ACME.id}`)
    await titled(DEFAULT, `Tickets · ${DEFAULT}`)
    await user.click(screen.getByRole('link', { name: 'Done' }))
    await user.click(screen.getByRole('link', { name: 'Not done' }))
    await waitFor(() => expect(api.count('GET /me')).toBeGreaterThanOrEqual(3))
    expect(api.count('GET /title')).toBe(1)
  })
})

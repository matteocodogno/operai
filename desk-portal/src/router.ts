/**
 * The portal's routes. A page is added to `routeTree` — under `guestRoute` when it needs a session — and with it a
 * case in router.test.tsx (AC-3.11: a route without one fails that test).
 */
import { createRootRoute, createRoute, createRouter, type RouterHistory } from '@tanstack/react-router'
import { StartingView } from './components/StartingView'
import { FailedView, NotFoundView, RootFailedView, RootStartingView, RootView } from './components/views'
import { safeNext } from './lib/next'
import { DeskPage } from './pages/DeskPage'
import { GuestLayout } from './pages/GuestLayout'
import { HomePage } from './pages/HomePage'
import { NewTicketPage } from './pages/NewTicketPage'
import { SignInPage } from './pages/SignInPage'
import { TicketPage } from './pages/TicketPage'

/** The frame, in each state the root itself can be in. */
export const rootOptions = {
  component: RootView,
  pendingComponent: RootStartingView,
  errorComponent: RootFailedView,
  notFoundComponent: NotFoundView,
}

export const rootRoute = createRootRoute(rootOptions)

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({ next: safeNext(search.next) }),
  component: SignInPage,
})

/** No path of its own: the pages under it are shown to a signed-in guest only. */
const guestRoute = createRoute({ getParentRoute: () => rootRoute, id: 'guest', component: GuestLayout })

const homeRoute = createRoute({ getParentRoute: () => guestRoute, path: '/', component: HomePage })

/**
 * Which tab of a desk's list: only `done` is written in the address. A ticket keeps it for the way back. The member
 * is always answered, or the router would keep an unknown value from the address.
 */
const tabSearch = (search: Record<string, unknown>): { state?: 'done' } => ({
  state: search.state === 'done' ? 'done' : undefined,
})

const deskRoute = createRoute({
  getParentRoute: () => guestRoute,
  path: '/d/$deskId',
  validateSearch: tabSearch,
  component: DeskPage,
})

const newTicketRoute = createRoute({
  getParentRoute: () => guestRoute,
  path: '/d/$deskId/new',
  component: NewTicketPage,
})

const ticketRoute = createRoute({
  getParentRoute: () => guestRoute,
  path: '/d/$deskId/t/$ticketId',
  validateSearch: tabSearch,
  component: TicketPage,
})

export const routeTree = rootRoute.addChildren([
  signInRoute,
  guestRoute.addChildren([homeRoute, deskRoute, newTicketRoute, ticketRoute]),
])

/** What every child route shows without saying so: these render inside the root's frame. */
export const routerDefaults = {
  defaultPendingComponent: StartingView,
  defaultErrorComponent: FailedView,
  defaultNotFoundComponent: NotFoundView,
}

export function createPortalRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history, ...routerDefaults })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createPortalRouter>
  }
}

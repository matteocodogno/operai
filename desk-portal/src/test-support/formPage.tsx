/**
 * A stand-in for the ticket forms, which come with later pages: it keeps what is typed, asks the portal to keep it
 * on screen when the session ends, and sends it through the session's `request`, as every page's request goes.
 */
/* eslint-disable react-refresh/only-export-components -- a test helper, never hot reloaded */
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { vi } from 'vitest'
import { LocaleProvider } from '../components/LocaleProvider'
import { SessionProvider } from '../components/SessionProvider'
import { safeNext } from '../lib/next'
import { useKeepOnSessionEnd, useSession } from '../lib/session'
import { GuestLayout } from '../pages/GuestLayout'
import { SignInPage } from '../pages/SignInPage'
import { rootOptions, routerDefaults } from '../router'

export const SEND = 'POST /desks/desk-acme/tickets'

function FormPage() {
  const { request } = useSession()
  const [title, setTitle] = useState('')
  useKeepOnSessionEnd(title !== '')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        request('/desks/desk-acme/tickets', { method: 'POST', body: { title } }).catch(() => {})
      }}
    >
      <input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
      <button type="submit">Send ticket</button>
    </form>
  )
}

export function renderFormPage() {
  vi.stubGlobal('scrollTo', () => {})
  const root = createRootRoute(rootOptions)
  const signIn = createRoute({
    getParentRoute: () => root,
    path: '/sign-in',
    validateSearch: (search: Record<string, unknown>): { next?: string } => ({ next: safeNext(search.next) }),
    component: SignInPage,
  })
  const guest = createRoute({ getParentRoute: () => root, id: 'guest', component: GuestLayout })
  const form = createRoute({ getParentRoute: () => guest, path: '/form', component: FormPage })
  const other = createRoute({ getParentRoute: () => guest, path: '/other', component: () => <p>other page</p> })
  const router = createRouter({
    routeTree: root.addChildren([signIn, guest.addChildren([form, other])]),
    history: createMemoryHistory({ initialEntries: ['/form'] }),
    ...routerDefaults,
  })
  const view = render(
    <LocaleProvider>
      <SessionProvider>
        <RouterProvider router={router as never} />
      </SessionProvider>
    </LocaleProvider>,
  )
  return { router, view, user: userEvent.setup() }
}

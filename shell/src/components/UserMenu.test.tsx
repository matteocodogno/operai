/**
 * @vitest-environment jsdom
 *
 * Component tests for UserMenu.
 *
 * Ported from estimai-ui/src/components/UserMenu.test.tsx (T6, specs/20260709-suite-shell,
 * AC-1.4; originally T8, specs/20260606-ui-auth-integration) — unchanged. The user menu is an avatar button that
 * opens a dropdown. The avatar is always visible; the full name/email, "My profile", and
 * the sign-out control live inside the menu.
 *
 * Asserts:
 *   (a) the avatar (image or initial fallback) renders without opening the menu.
 *   (b) clicking the avatar opens a menu showing the user's name (and email).
 *   (c) the name is NOT visible until the menu is opened.
 *   (d) the sign-out item inside the menu calls onSignOut.
 *   (e) the menu closes on Escape.
 *   (f) "My profile" (T15, specs/20260803-employee-address, US-6 AC-6.1, ADR 20260804-shell-identity-scoped-non-tool-screens-account-route) is a real
 *       link to /account and closes the menu when activated.
 *
 * `renderUserMenu` wraps every render in a real, minimal TanStack Router harness
 * (mirroring Sidebar.test.tsx / Bell.test.tsx's technique) because UserMenu (T15) now
 * renders a genuine `<Link to="/account">` inside the open menu — `useLinkProps` throws
 * outside a `<RouterProvider>` (`Cannot read properties of null (reading 'isServer')`), so
 * a bare `render(<UserMenu .../>)` no longer works once the menu is opened. A mocked
 * `Link` would also test nothing real about the "My profile" navigation.
 *
 * Every test below passes an explicit `onSignOut`, so the component's default
 * (wired to shell/session's `signOut`, see UserMenu.tsx) is not exercised here — that
 * default is a static wiring guarantee (source-verified: `onSignOut = defaultOnSignOut`
 * imports `signOut` from ../lib/session), not independently re-tested at this layer to
 * avoid duplicating session.test.ts's coverage of signOut's own behavior.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react'
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import type { PermissionsResult } from '../lib/session'
import UserMenu from './UserMenu'

// `usePermissions` (shell/session) IS mocked: the "My calendar" row is gated on the resolved `apps`
// (specs/20261126-meeting-scheduling, T51, AC-8.1). Every other export stays real.
const { usePermissions } = vi.hoisted(() => ({ usePermissions: vi.fn() }))
vi.mock('../lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/session')>()),
  usePermissions,
}))

const permissionsWith = (apps: string[]): PermissionsResult => ({
  epoch: 1,
  apps,
  roles: [],
  departments: [],
  permissions: [],
})

// "My hours" is offered only by a shell built with an hours-api origin (isHoursConfigured): these tests are of one.
beforeEach(() => {
  vi.stubEnv('VITE_HOURS_API_URL', 'http://hours-api.test')
  usePermissions.mockReturnValue(permissionsWith([]))
})

afterEach(() => {
  vi.unstubAllEnvs()
  cleanup()
  window.history.pushState(null, '', '/')
})

type UserMenuProps = Parameters<typeof UserMenu>[0]

/**
 * Builds a tiny router — a root layout rendering UserMenu + an Outlet, an index route,
 * and an `/account` route with recognizable content — then renders it, mirroring
 * Sidebar.test.tsx's `renderSidebarAt` / Bell.test.tsx's `renderBellAt` harness. Awaits
 * the avatar button before returning — the initial route match resolves asynchronously,
 * so a synchronous `render()` alone leaves the DOM empty for the first tick (same reason
 * Sidebar.test.tsx's harness awaits its own always-rendered element).
 */
async function renderUserMenu(props: UserMenuProps) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <UserMenu {...props} />
        <Outlet />
      </>
    ),
  })
  const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/' })
  const accountRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/account',
    component: () => <p data-testid="account-content">account</p>,
  })
  const myMeetingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/my-meetings',
    component: () => <p data-testid="my-meetings-content">my meetings</p>,
  })
  const devicesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/devices',
    component: () => <p data-testid="devices-content">devices</p>,
  })
  const hoursRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/hours',
    component: () => <p data-testid="hours-content">hours</p>,
  })
  const routeTree = rootRoute.addChildren([indexRoute, accountRoute, devicesRoute, myMeetingsRoute, hoursRoute])
  const router = createRouter({ routeTree })
  const utils = render(<RouterProvider router={router} />)
  const displayName = props.user.name || props.user.email || 'Account'
  await screen.findByRole('button', { name: displayName })
  return { router, ...utils }
}

const openMenu = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }))
}

describe('UserMenu', () => {
  describe('(a) avatar renders without opening the menu', () => {
    it('renders the avatar image when an image URL is provided', async () => {
      await renderUserMenu({
        user: { name: 'Alice Welld', email: null, image: 'https://example.com/avatar.png' },
        onSignOut: () => {},
      })
      const img = screen.getByRole('img', { name: 'Alice Welld' }) as HTMLImageElement
      expect(img.src).toBe('https://example.com/avatar.png')
    })

    it('shows an initial-letter fallback when no image is provided', async () => {
      await renderUserMenu({ user: { name: 'Bob Builder', email: null, image: null }, onSignOut: () => {} })
      const fallback = screen.getByLabelText('Bob Builder')
      expect(fallback.tagName.toLowerCase()).toBe('span')
      expect(fallback.textContent).toBe('B')
    })
  })

  describe('(b) opening the menu reveals the name/email', () => {
    it('shows the name after the avatar is clicked', async () => {
      await renderUserMenu({
        user: { name: 'Alice Welld', email: 'alice@welld.ch', image: null },
        onSignOut: () => {},
      })
      openMenu('Alice Welld')
      const menu = screen.getByRole('menu')
      expect(menu.textContent).toContain('Alice Welld')
      expect(menu.textContent).toContain('alice@welld.ch')
    })

    it('falls back to email as the name when user.name is null', async () => {
      await renderUserMenu({ user: { name: null, email: 'alice@welld.ch', image: null }, onSignOut: () => {} })
      openMenu('alice@welld.ch')
      expect(screen.getByRole('menu').textContent).toContain('alice@welld.ch')
    })

    it('falls back to "Account" when both name and email are null', async () => {
      await renderUserMenu({ user: { name: null, email: null, image: null }, onSignOut: () => {} })
      openMenu('Account')
      expect(screen.getByRole('menu').textContent).toContain('Account')
    })
  })

  describe('(c) the menu is closed by default', () => {
    it('does not render a menu until the avatar is clicked', async () => {
      await renderUserMenu({
        user: { name: 'Alice Welld', email: 'alice@welld.ch', image: null },
        onSignOut: () => {},
      })
      expect(screen.queryByRole('menu')).toBeNull()
      // The name is not present anywhere until opened.
      expect(screen.queryByText('alice@welld.ch')).toBeNull()
    })
  })

  describe('(d) sign-out lives inside the menu and calls onSignOut', () => {
    it('invokes onSignOut exactly once when the sign-out item is clicked', async () => {
      const onSignOut = vi.fn()
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut })
      // Not present before opening.
      expect(screen.queryByRole('menuitem', { name: 'Sign out' })).toBeNull()

      openMenu('Alice Welld')
      fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }))
      expect(onSignOut).toHaveBeenCalledTimes(1)
    })
  })

  describe('(e) the menu closes on Escape', () => {
    it('hides the menu when Escape is pressed', async () => {
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      openMenu('Alice Welld')
      expect(screen.getByRole('menu')).toBeDefined()

      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
    })
  })

  describe('(f) "My profile" links to /account (T15, AC-6.1)', () => {
    it('is not present before the menu is opened', async () => {
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      expect(screen.queryByRole('menuitem', { name: 'My profile' })).toBeNull()
    })

    it('renders a menuitem linking to /account, between the identity block and Sign out', async () => {
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      openMenu('Alice Welld')

      const menu = screen.getByRole('menu')
      const items = menu.querySelectorAll('[role="menuitem"]')
      expect(items).toHaveLength(5)
      expect(items[0].textContent).toBe('My profile')
      expect(items[0].getAttribute('href')).toBe('/account')
      expect(items[1].textContent).toBe('My devices')
      expect(items[2].textContent).toBe('My meetings')
      expect(items[2].getAttribute('href')).toBe('/my-meetings')
      expect(items[3].textContent).toBe('My hours')
      expect(items[3].getAttribute('href')).toBe('/hours')
      expect(items[4].textContent).toBe('Sign out')
    })

    it('navigates to /account and closes the menu when clicked', async () => {
      const { router } = await renderUserMenu({
        user: { name: 'Alice Welld', email: null, image: null },
        onSignOut: () => {},
      })
      openMenu('Alice Welld')

      fireEvent.click(screen.getByRole('menuitem', { name: 'My profile' }))

      expect(await screen.findByTestId('account-content')).not.toBeNull()
      expect(router.state.location.pathname).toBe('/account')
      expect(screen.queryByRole('menu')).toBeNull()
    })
  })

  describe('(g) "My devices" links to /devices (T42, specs/20261006-hardware-inventory, AC-4.1, ADR 20261006-ungated-second-federated-entry-of-a-gated-remote)', () => {
    it('is a real link directly after "My profile", visible to any signed-in user', async () => {
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      openMenu('Alice Welld')

      const item = screen.getByRole('menuitem', { name: 'My devices' })
      expect(item.tagName).toBe('A')
      expect(item.getAttribute('href')).toBe('/devices')
      expect(item.previousElementSibling?.textContent).toBe('My profile')
    })

    it('navigates to /devices and closes the menu when clicked', async () => {
      const { router } = await renderUserMenu({
        user: { name: 'Alice Welld', email: null, image: null },
        onSignOut: () => {},
      })
      openMenu('Alice Welld')

      fireEvent.click(screen.getByRole('menuitem', { name: 'My devices' }))

      expect(await screen.findByTestId('devices-content')).not.toBeNull()
      expect(router.state.location.pathname).toBe('/devices')
      expect(screen.queryByRole('menu')).toBeNull()
    })
    // The Italian rendering moved to src/italian.test.tsx: the language is now
    // resolved once for the suite (<html lang>), not by this menu at render time.
  })

  describe('(h) "My meetings" links to /my-meetings (specs/20261104-meetings, AC-10.1, ADR 20261006-ungated-second-federated-entry-of-a-gated-remote shape)', () => {
    it('is a real link directly after "My devices", visible to any signed-in user', async () => {
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      openMenu('Alice Welld')

      const item = screen.getByRole('menuitem', { name: 'My meetings' })
      expect(item.tagName).toBe('A')
      expect(item.getAttribute('href')).toBe('/my-meetings')
      expect(item.previousElementSibling?.textContent).toBe('My devices')
    })

    it('navigates to /my-meetings and closes the menu when clicked', async () => {
      const { router } = await renderUserMenu({
        user: { name: 'Alice Welld', email: null, image: null },
        onSignOut: () => {},
      })
      openMenu('Alice Welld')

      fireEvent.click(screen.getByRole('menuitem', { name: 'My meetings' }))

      expect(await screen.findByTestId('my-meetings-content')).not.toBeNull()
      expect(router.state.location.pathname).toBe('/my-meetings')
      expect(screen.queryByRole('menu')).toBeNull()
    })
  })

  describe('(j) "My calendar" links to /meetings/calendar, only with meetings:access (specs/20261126-meeting-scheduling, T51, AC-8.1)', () => {
    const alice = { name: 'Alice Welld', email: null, image: null }

    it('is absent while permissions are still resolving (the empty first value)', async () => {
      usePermissions.mockReturnValue(permissionsWith([]))
      await renderUserMenu({ user: alice, onSignOut: () => {} })
      openMenu('Alice Welld')

      expect(screen.queryByRole('menuitem', { name: 'My calendar' })).toBeNull()
      expect(screen.getByRole('menuitem', { name: 'My meetings' }).nextElementSibling?.textContent).toBe('My hours')
    })

    it('is absent for a user with other tool access but not meetings', async () => {
      usePermissions.mockReturnValue(permissionsWith(['estimai', 'crm', 'projects']))
      await renderUserMenu({ user: alice, onSignOut: () => {} })
      openMenu('Alice Welld')

      expect(screen.queryByRole('menuitem', { name: 'My calendar' })).toBeNull()
      expect(screen.getByRole('menu').querySelectorAll('[role="menuitem"]')).toHaveLength(5)
    })

    it('is a real link directly after "My meetings" (before "My hours") with meetings access', async () => {
      usePermissions.mockReturnValue(permissionsWith(['estimai', 'meetings']))
      await renderUserMenu({ user: alice, onSignOut: () => {} })
      openMenu('Alice Welld')

      const items = [...screen.getByRole('menu').querySelectorAll('[role="menuitem"]')]
      expect(items.map((item) => item.textContent)).toEqual([
        'My profile',
        'My devices',
        'My meetings',
        'My calendar',
        'My hours',
        'Sign out',
      ])
      const item = screen.getByRole('menuitem', { name: 'My calendar' })
      expect(item.tagName).toBe('A')
      expect(item.getAttribute('href')).toBe('/meetings/calendar')
    })

    it('appears when permissions resolve after the first render, with the menu open', async () => {
      // A tiny external store behind the mocked hook, so the SAME mounted menu re-renders when the value changes.
      let current = permissionsWith([])
      const listeners = new Set<() => void>()
      usePermissions.mockImplementation(() =>
        useSyncExternalStore(
          (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          () => current,
        ),
      )
      await renderUserMenu({ user: alice, onSignOut: () => {} })
      openMenu('Alice Welld')
      expect(screen.queryByRole('menuitem', { name: 'My calendar' })).toBeNull()

      act(() => {
        current = permissionsWith(['meetings'])
        listeners.forEach((listener) => listener())
      })

      expect((await screen.findByRole('menuitem', { name: 'My calendar' })).getAttribute('href')).toBe('/meetings/calendar')
    })

    it('keeps "My meetings" and the rest of the menu untouched when the calendar row is shown', async () => {
      usePermissions.mockReturnValue(permissionsWith(['meetings']))
      await renderUserMenu({ user: alice, onSignOut: () => {} })
      openMenu('Alice Welld')

      expect(screen.getByRole('menuitem', { name: 'My meetings' }).getAttribute('href')).toBe('/my-meetings')
      expect(screen.getByRole('menuitem', { name: 'My hours' }).previousElementSibling?.textContent).toBe('My calendar')
    })
  })

  describe('(i) "My hours" links to /hours (specs/20261112-time-tracking, AC-5.1, design S6, ADR 20261112-hours-ui-ungated-remote)', () => {
    it('is a real link directly after "My meetings", visible to any signed-in user', async () => {
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      openMenu('Alice Welld')

      const item = screen.getByRole('menuitem', { name: 'My hours' })
      expect(item.tagName).toBe('A')
      expect(item.getAttribute('href')).toBe('/hours')
      expect(item.previousElementSibling?.textContent).toBe('My meetings')
      expect(item.nextElementSibling?.textContent).toBe('Sign out')
    })

    it('is not offered when the shell was built without an hours-api origin', async () => {
      vi.stubEnv('VITE_HOURS_API_URL', '')
      await renderUserMenu({ user: { name: 'Alice Welld', email: null, image: null }, onSignOut: () => {} })
      openMenu('Alice Welld')

      expect(screen.queryByRole('menuitem', { name: 'My hours' })).toBeNull()
      expect(screen.getByRole('menuitem', { name: 'My meetings' }).nextElementSibling?.textContent).toBe('Sign out')
    })

    it('navigates to /hours and closes the menu when clicked', async () => {
      const { router } = await renderUserMenu({
        user: { name: 'Alice Welld', email: null, image: null },
        onSignOut: () => {},
      })
      openMenu('Alice Welld')

      fireEvent.click(screen.getByRole('menuitem', { name: 'My hours' }))

      expect(await screen.findByTestId('hours-content')).not.toBeNull()
      expect(router.state.location.pathname).toBe('/hours')
      expect(screen.queryByRole('menu')).toBeNull()
    })
  })
})

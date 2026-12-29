// @vitest-environment jsdom
/**
 * The sign-in page leads on once. In a real browser it is still mounted for a moment after the address has changed,
 * its `next` already gone: moving again then would take the guest from the page they asked for to `/`. jsdom commits
 * the new page in the same step, so that moment is made here, with the router stood in for.
 */
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SessionContext, type Session } from '../lib/session'
import { SignInPage } from '../pages/SignInPage'
import { LocaleProvider } from './LocaleProvider'

const page = { next: undefined as string | undefined }
const router = { history: { location: { pathname: '/sign-in' }, replace: vi.fn() } }

vi.mock('@tanstack/react-router', () => ({ useRouter: () => router, useSearch: () => ({ next: page.next }) }))

describe('SignInPage', () => {
  it('moves a signed-in guest on once, not again when `next` is gone with the address', () => {
    const session = {
      state: { status: 'signed_in', expired: false, me: { email: 'ann@client.example', desks: [] } },
    } as unknown as Session
    const tree = () => (
      <LocaleProvider>
        <SessionContext.Provider value={session}>
          <SignInPage />
        </SessionContext.Provider>
      </LocaleProvider>
    )
    page.next = '/d/desk-2'
    const view = render(tree())

    router.history.location.pathname = '/d/desk-2'
    page.next = undefined
    view.rerender(tree())

    expect(router.history.replace.mock.calls).toEqual([['/d/desk-2']])
  })
})

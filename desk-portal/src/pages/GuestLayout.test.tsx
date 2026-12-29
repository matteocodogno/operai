// @vitest-environment jsdom
/** What stands around a signed-in guest's page: the check of a restored page, and the way out to sign-in. */
import { act, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, deferred, fakeApi, me, renderPortal, reply, signedIn, signedOut } from '../test-support/portal'

const t = catalogs.en

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const restore = () =>
  act(async () => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))

async function onDesk() {
  const api = fakeApi({ 'GET /me': signedIn() })
  const page = renderPortal(`/d/${ACME.id}`)
  await screen.findByRole('link', { name: t.tickets.done })
  await waitFor(() => expect(screen.queryByText(t.states.loading)).toBeNull())
  return { api, ...page }
}

const shownName = () => screen.queryByRole('heading', { level: 1, name: ACME.name })
/** The checking view's own line; the list under it, being read again too, has its own words. */
const checking = () => screen.queryByText(t.states.loading)

describe('a restored page', () => {
  it('shows that it is checking, in place of the page, until `/me` has answered', async () => {
    const { api } = await onDesk()
    const answer = deferred()
    api.routes['GET /me'] = () => answer.promise
    await restore()
    expect(checking()).not.toBeNull()
    expect(shownName()).toBeNull()

    await act(async () => answer.resolve(reply(200, me(ACME))))
    await waitFor(() => expect(checking()).toBeNull())
    expect(shownName()).not.toBeNull()
  })

  it('stops saying it is checking when the check fails, and offers to try again', async () => {
    const { api } = await onDesk()
    api.routes['GET /me'] = new TypeError('offline')
    await restore()
    expect(await screen.findByText(t.states.loadFailed)).toBeTruthy()
    expect(checking()).toBeNull()
  })
})

describe('leaving for sign-in', () => {
  // Kept in the history, the page would send Back to sign-in again and again.
  it('takes the place of the page in the history', async () => {
    fakeApi({ 'GET /me': signedOut })
    const { router } = renderPortal(`/d/${ACME.id}`)
    await screen.findByRole('heading', { level: 1, name: t.signIn.title })
    expect(router.history.length).toBe(1)
    expect(router.state.location.search).toEqual({ next: `/d/${ACME.id}` })
  })
})

// @vitest-environment jsdom
/** `/` goes to the first desk by name, and is not a page to come back to. */
import { act, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, BETA, fakeApi, renderPortal, signedIn } from '../test-support/portal'

const t = catalogs.en

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

describe('HomePage', () => {
  it('leaves Back leading to the page before, not to `/` and forward again', async () => {
    fakeApi({ 'GET /me': signedIn(ACME, BETA) })
    const { router, user } = renderPortal('/no-such-page')
    await user.click(await screen.findByRole('link', { name: t.states.goToDesks }))
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    expect(router.state.location.pathname).toBe(`/d/${ACME.id}`)

    act(() => router.history.back())
    await screen.findByRole('heading', { level: 1, name: t.states.notFound })
    expect(router.state.location.pathname).toBe('/no-such-page')
  })
})

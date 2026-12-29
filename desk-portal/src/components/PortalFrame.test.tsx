// @vitest-environment jsdom
/** The frame every page stands in: the tab's title while the header has none, and the way past the header. */
import { act, fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, deferred, fakeApi, headerTitle, renderPortal, reply, signedIn } from '../test-support/portal'

const t = catalogs.en

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

describe('PortalFrame', () => {
  it('puts the deployment’s own default title in the tab while the header has none (AC-10.9)', async () => {
    const api = fakeApi({ 'GET /me': signedIn(), 'GET /title': reply(200, { title: 'Assistenza Rossi' }) })
    renderPortal(`/d/${ACME.id}`)
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    expect(document.title).toBe(`${t.desks.tabTitle} · Assistenza Rossi`)

    // A restored page: no title is shown until `/me` has said who is there.
    api.routes['GET /me'] = () => deferred().promise
    await act(async () => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))

    expect(headerTitle()).toBeNull()
    expect(document.title).toBe('Assistenza Rossi')
  })

  it('skips to the content by focus alone, leaving the address as it is', async () => {
    fakeApi({ 'GET /me': signedIn() })
    renderPortal(`/d/${ACME.id}`)
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    // False: the browser was stopped from following the anchor.
    expect(fireEvent.click(screen.getByRole('link', { name: t.frame.skipToContent }))).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })
})

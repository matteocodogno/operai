// @vitest-environment jsdom
/** AC-3.9: a guest whose last desk was removed or deactivated gets a page that says so, and nothing from before. */
import { screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, BETA, fakeApi, frameHeader, problem, renderPortal, reply, signedIn } from '../test-support/portal'

const t = catalogs.en

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const noAccess = () => screen.findByRole('heading', { level: 1, name: t.desks.noAccess })
const noDesk = () => problem(403, 'no_desk')

describe('no access to any desk', () => {
  it.each(['/', `/d/${ACME.id}`, '/sign-in'])('is what %s shows, with its heading focused', async (address) => {
    fakeApi({ 'GET /me': noDesk })
    renderPortal(address)
    const heading = await noAccess()
    expect(document.activeElement).toBe(heading)
    expect(screen.getByRole('alert').textContent).toContain(t.desks.noAccessBody)
    // The refusal carries no address, and the page holds none.
    const header = frameHeader()
    expect(header.textContent).not.toContain('@')
    expect(within(header).getByRole('button', { name: t.frame.signOut })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /desk/i })).toBeNull()
  })

  it('keeps the address it already held, and nothing else of the desk', async () => {
    const api = fakeApi({ 'GET /me': signedIn(ACME, BETA) })
    const { user } = renderPortal('/')
    await screen.findByRole('heading', { level: 1, name: ACME.name })
    api.routes['GET /me'] = noDesk
    await user.click(screen.getByRole('button', { name: t.frame.changeDeskCurrent(ACME.name) }))
    await user.click(screen.getByRole('menuitem', { name: BETA.name }))

    await noAccess()
    expect(within(frameHeader()).getByText('ann@client.example')).toBeTruthy()
    expect(document.body.textContent).not.toContain(ACME.name)
    expect(document.body.textContent).not.toContain(BETA.name)
  })

  it('leaves by signing out', async () => {
    fakeApi({ 'GET /me': noDesk, 'POST /sign-out': reply(204) })
    const { user, router } = renderPortal('/')
    await noAccess()
    await user.click(screen.getByRole('button', { name: t.frame.signOut }))
    const heading = await screen.findByRole('heading', { level: 1, name: t.signIn.title })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByText(t.session.signedOut)).toBeTruthy()
    expect(router.state.location.href).toBe('/sign-in')
  })

  it('is said in Italian too', async () => {
    fakeApi({ 'GET /me': noDesk })
    const { user } = renderPortal('/')
    await noAccess()
    await user.click(screen.getByRole('button', { name: 'Italiano' }))
    expect(screen.getByRole('heading', { level: 1, name: catalogs.it.desks.noAccess })).toBeTruthy()
  })
})

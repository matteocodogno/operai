// @vitest-environment jsdom
/**
 * The session as the guest meets it: what ends it (AC-3.6, AC-3.7, AC-3.9), and what must NOT change it — an answer
 * that was overtaken, a refusal of an earlier session, a second press. The last ones are races, so they are driven
 * through a probe that holds the session every page reads, with answers the test lets go in its own order.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession, type Session } from '../lib/session'
import { TITLE_WAIT_MS } from '../lib/title'
import { catalogs } from '../strings'
import {
  ACME,
  BETA,
  deferred,
  fakeApi,
  frameHeader,
  headerTitle,
  me,
  problem,
  renderPortal,
  reply,
  signedIn,
  signedOut,
} from '../test-support/portal'
import { SessionProvider } from './SessionProvider'

const t = catalogs.en
const EMAIL = 'ann@client.example'
const noDesk = () => problem(403, 'no_desk')

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

/** A page brought back by Back or Forward, as the browser keeps it in memory. */
const restore = () =>
  act(async () => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const heading = (name: string) => screen.findByRole('heading', { level: 1, name })
const signOutButton = () => within(frameHeader()).getByRole<HTMLButtonElement>('button', { name: t.frame.signOut })

async function signInOnThePage(user: ReturnType<typeof renderPortal>['user']) {
  await user.type(await screen.findByRole('textbox', { name: t.signIn.email }), EMAIL)
  await user.click(button(t.signIn.sendCode))
  await user.type(await screen.findByRole('textbox', { name: t.signIn.code }), '12345678{Enter}')
}

describe('a page brought back by Back or Forward', () => {
  it('leaves the no-access page for sign-in, saying the session has ended (AC-3.6)', async () => {
    const api = fakeApi({ 'GET /me': noDesk })
    const { router } = renderPortal(`/d/${ACME.id}`)
    await heading(t.desks.noAccess)

    api.routes['GET /me'] = signedOut
    await restore()

    await heading(t.signIn.title)
    expect(screen.getByText(t.session.ended)).toBeTruthy()
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(router.state.location.search).toEqual({ next: `/d/${ACME.id}` })
  })

  it('keeps the address the no-access page already held when there is still no desk', async () => {
    const api = fakeApi({ 'GET /me': signedIn() })
    renderPortal(`/d/${ACME.id}`)
    await heading(ACME.name)
    api.routes['GET /me'] = noDesk
    await restore()
    await heading(t.desks.noAccess)

    const reads = api.count('GET /me')
    await restore()
    await waitFor(() => expect(api.count('GET /me')).toBe(reads + 1))
    await act(async () => {})
    expect(within(frameHeader()).getByText(EMAIL)).toBeTruthy()
  })

  it('keeps on sign-in the line that says why the guest is there', async () => {
    const api = fakeApi({ 'GET /me': signedIn(), 'POST /sign-out': reply(204) })
    const { user } = renderPortal('/')
    await heading(ACME.name)
    await user.click(signOutButton())
    await screen.findByText(t.session.signedOut)

    api.routes['GET /me'] = signedOut
    await restore()

    expect(screen.getByText(t.session.signedOut)).toBeTruthy()
    expect(screen.queryByText(t.session.ended)).toBeNull()
    expect(headerTitle()).toBe('Service desk WellD')
  })
})

describe('signing out', () => {
  const failing = () => fakeApi({ 'GET /me': signedIn(ACME, BETA), 'POST /sign-out': problem(500, 'internal') })

  it('leaves a guest who could not be signed out on the page they were on', async () => {
    failing()
    const { user, router } = renderPortal(`/d/${BETA.id}`)
    await heading(BETA.name)
    await user.click(signOutButton())
    await screen.findByText(t.frame.signOutFailed)
    expect(router.state.location.pathname).toBe(`/d/${BETA.id}`)
  })

  it('goes on saying the guest is still signed in after `/me` is read again', async () => {
    const api = failing()
    const { user } = renderPortal(`/d/${ACME.id}`)
    await heading(ACME.name)
    await user.click(signOutButton())
    await screen.findByText(t.frame.signOutFailed)

    const reads = api.count('GET /me')
    await user.click(screen.getByRole('link', { name: t.tickets.done }))
    await waitFor(() => expect(api.count('GET /me')).toBeGreaterThan(reads))
    await act(async () => {})
    expect(screen.getByText(t.frame.signOutFailed)).toBeTruthy()
  })

  it('stops saying so once the session has ended anyway', async () => {
    const api = failing()
    const { user } = renderPortal('/')
    await heading(ACME.name)
    await user.click(signOutButton())
    await screen.findByText(t.frame.signOutFailed)

    api.routes['GET /me'] = signedOut
    await restore()

    await heading(t.signIn.title)
    expect(screen.queryByText(t.frame.signOutFailed)).toBeNull()
  })

  it('offers Sign out again, not busy, to whoever signs in next', async () => {
    const api = fakeApi({
      'GET /me': signedIn(),
      'POST /sign-out': reply(204),
      'POST /sign-in/code': reply(202, { sent: true }),
    })
    api.routes['POST /sign-in/verify'] = () => {
      api.routes['GET /me'] = signedIn()
      return reply(200, { desks: [ACME] })
    }
    const { user } = renderPortal('/')
    await heading(ACME.name)
    await user.click(signOutButton())
    await heading(t.signIn.title)

    await signInOnThePage(user)
    await heading(ACME.name)
    expect(signOutButton().getAttribute('aria-busy')).toBeNull()
  })

  it('takes a success whose body cannot be read as signed out', async () => {
    fakeApi({ 'GET /me': signedIn(), 'POST /sign-out': reply(200) })
    const { user } = renderPortal('/')
    await heading(ACME.name)
    await user.click(signOutButton())
    await screen.findByText(t.session.signedOut)
  })

  it('takes no answer that is not a success as signed out', async () => {
    fakeApi({ 'GET /me': signedIn(), 'POST /sign-out': reply(300) })
    const { user } = renderPortal('/')
    await heading(ACME.name)
    await user.click(signOutButton())
    await screen.findByText(t.frame.signOutFailed)
  })

  it('leads to sign-in from a page that does not exist too', async () => {
    fakeApi({ 'GET /me': signedIn(), 'POST /sign-out': reply(204) })
    const { user, router } = renderPortal('/no-such-page')
    await heading(t.states.notFound)
    await user.click(signOutButton())
    await screen.findByText(t.session.signedOut)
    expect(router.state.location.pathname).toBe('/sign-in')
  })
})

describe('reading the session', () => {
  it.each(['sign_in_required', 'no_desk'])('does not take a server error that says %s for a refusal', async (code) => {
    fakeApi({ 'GET /me': problem(500, code) })
    renderPortal('/')
    expect(await screen.findByText(t.states.loadFailed)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('offers to try again as often as the first read fails', async () => {
    const api = fakeApi({ 'GET /me': new TypeError('offline') })
    const { user } = renderPortal('/')
    await user.click(await screen.findByRole('button', { name: t.states.retry }))
    await waitFor(() => expect(api.count('GET /me')).toBe(2))
    api.routes['GET /me'] = signedIn()
    await user.click(await screen.findByRole('button', { name: t.states.retry }))
    await heading(ACME.name)
  })
})

/** The session itself, as every page reads it. */
async function probe(routes: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi({ 'GET /me': signedIn(), ...routes })
  let session!: Session
  function Probe() {
    session = useSession()
    return null
  }
  render(
    <SessionProvider>
      <Probe />
    </SessionProvider>,
  )
  await waitFor(() => expect(session.state.status).toBe('signed_in'))
  return { api, session: () => session }
}

type Probed = Awaited<ReturnType<typeof probe>>

/** A request of a page, its answer held until the test lets it go. */
function send({ api, session }: Probed, path: `/${string}` = '/desks/desk-acme/tickets') {
  const answer = deferred()
  api.routes[`GET ${path}`] = () => answer.promise
  const done = session()
    .request(path)
    .then(
      () => {},
      () => {},
    )
  return (reply_: Response) =>
    act(async () => {
      answer.resolve(reply_)
      await done
    })
}

/** A read of `/me`, its answer held the same way. */
function ask({ api, session }: Probed) {
  const answer = deferred()
  api.routes['GET /me'] = () => answer.promise
  let done!: Promise<unknown>
  act(() => {
    done = session().read()
  })
  return (reply_: Response) =>
    act(async () => {
      answer.resolve(reply_)
      await done
    })
}

const read = (probed: Probed, answer: () => Response) => {
  probed.api.routes['GET /me'] = answer
  return act(async () => void (await probed.session().read()))
}
const meAnswer = () => reply(200, me(ACME))
const ended = () => problem(401, 'sign_in_required')

describe('answers that arrive late', () => {
  it('applies only the answer to the latest question', async () => {
    const probed = await probe()
    const older = ask(probed)
    await read(probed, meAnswer)
    await older(ended())
    expect(probed.session().state.status).toBe('signed_in')
  })

  it('never brings a session back after signing out, though the page was restored since', async () => {
    const probed = await probe({ 'POST /sign-out': reply(204) })
    const before = ask(probed)
    await act(async () => void (await probed.session().signOut()))
    probed.api.routes['GET /me'] = () => deferred().promise
    await restore()

    await before(meAnswer())
    expect(probed.session().state).toEqual({ status: 'signed_out', notice: 'signed_out' })
  })

  it.each([
    ['401', ended, 'signed_out'],
    ['403 no_desk', noDesk, 'no_desk'],
  ])('never brings a session back after a request answered %s', async (_name, refusal, status) => {
    const probed = await probe()
    const before = ask(probed)
    await send(probed)(refusal())
    ask(probed)

    await before(meAnswer())
    expect(probed.session().state.status).toBe(status)
  })

  it('ends the session on a refused request though `/me` was read while it was on its way', async () => {
    const probed = await probe()
    const slow = send(probed)
    await read(probed, meAnswer)
    await slow(ended())
    expect(probed.session().state.status).toBe('signed_out')
  })

  it('ignores a refusal of the session that ended before the one now held', async () => {
    const probed = await probe()
    const slow = send(probed)
    await send(probed, '/desks/desk-acme/other')(ended())
    await read(probed, meAnswer)

    await slow(ended())
    expect(probed.session().state.status).toBe('signed_in')
  })

  it('ignores a refusal of the session signed out of before the one now held', async () => {
    const probed = await probe({ 'POST /sign-out': reply(204) })
    const slow = send(probed)
    await act(async () => void (await probed.session().signOut()))
    await read(probed, meAnswer)

    await slow(ended())
    expect(probed.session().state.status).toBe('signed_in')
  })

  it('takes the first of two refusals and nothing from the second', async () => {
    const probed = await probe()
    const first = send(probed)
    const second = send(probed, '/desks/desk-acme/other')
    await first(ended())
    await second(noDesk())
    expect(probed.session().state).toEqual({ status: 'signed_out', notice: 'ended' })
  })

  it('sends one sign-out for two presses, and does not call the second one done', async () => {
    const answer = deferred()
    const probed = await probe({ 'POST /sign-out': () => answer.promise })
    const results: Promise<boolean>[] = []
    act(() => {
      results.push(probed.session().signOut(), probed.session().signOut())
    })
    expect(await results[1]).toBe(false)
    expect(probed.api.count('POST /sign-out')).toBe(1)
    await act(async () => answer.resolve(reply(204)))
    expect(await results[0]).toBe(true)
  })
})

describe('a form that asked to stay (S8)', () => {
  const hold = (probed: Probed) => {
    let release!: () => void
    act(() => {
      release = probed.session().hold()
    })
    return () => act(async () => release())
  }

  it('lets go without ending a session that has not ended', async () => {
    const probed = await probe()
    await hold(probed)()
    expect(probed.session().state.status).toBe('signed_in')
  })

  it('keeps the page until the last thing that held it lets go', async () => {
    const probed = await probe()
    const first = hold(probed)
    const second = hold(probed)
    await send(probed)(ended())
    await first()
    expect(probed.session().state).toMatchObject({ status: 'signed_in', expired: true })
    await second()
    expect(probed.session().state).toEqual({ status: 'signed_out', notice: 'ended' })
  })

  it('keeps the page when it lets go and holds again at once', async () => {
    const probed = await probe()
    let release!: () => void
    act(() => {
      release = probed.session().hold()
    })
    await send(probed)(ended())
    await act(async () => {
      release()
      probed.session().hold()
    })
    expect(probed.session().state).toMatchObject({ status: 'signed_in', expired: true })
  })

  it('leaves what a sign-out said when it lets go afterwards', async () => {
    const probed = await probe({ 'POST /sign-out': reply(204) })
    const release = hold(probed)
    await act(async () => void (await probed.session().signOut()))
    await release()
    expect(probed.session().state).toEqual({ status: 'signed_out', notice: 'signed_out' })
  })
})

describe('asking for the default title', () => {
  /** `/me` answers; `/title` never does, and each question is kept. */
  function silentTitle() {
    const signals: (AbortSignal | null | undefined)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        if (!String(input).endsWith('/title')) return Promise.resolve(reply(200, me(ACME)))
        signals.push(init?.signal)
        return new Promise(() => {})
      }),
    )
    return signals
  }

  it('asks once at a time, and gives the question up when it takes too long', async () => {
    vi.useFakeTimers()
    try {
      const signals = silentTitle()
      let session!: Session
      function Probe() {
        session = useSession()
        return null
      }
      render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      )
      await act(async () => {})
      await act(async () => void (await session.read()))
      expect(signals).toHaveLength(1)
      expect(signals[0]?.aborted).toBe(false)

      await act(async () => void (await vi.advanceTimersByTimeAsync(TITLE_WAIT_MS)))
      expect(signals[0]?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

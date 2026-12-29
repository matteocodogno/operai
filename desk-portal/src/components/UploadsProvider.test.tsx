// @vitest-environment jsdom
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SessionContext, type Session, type SessionState } from '../lib/session'
import { uploadsKey, useUploadStore, type UploadStore } from '../lib/uploads'
import { UploadsProvider } from './UploadsProvider'

const signedIn: SessionState = {
  status: 'signed_in',
  expired: false,
  me: { email: 'guest@example.test', desks: [] },
}

function setUp() {
  const release = vi.fn()
  const hold = vi.fn(() => release)
  let store!: UploadStore
  function Probe() {
    store = useUploadStore()
    return null
  }
  const tree = (state: SessionState) => (
    <SessionContext.Provider value={{ state, hold } as unknown as Session}>
      <UploadsProvider>
        <Probe />
      </UploadsProvider>
    </SessionContext.Provider>
  )
  const view = render(tree(signedIn))
  const key = uploadsKey('guest@example.test', 'desk', 'ticket')
  /** A file whose upload link never comes, so it stays on its way. */
  const send = () =>
    act(async () => {
      store.created(key, {
        deskId: 'desk',
        ticketId: 'ticket',
        request: (() => new Promise(() => {})) as Session['request'],
        files: [
          {
            fileId: 'file',
            kind: 'attachment',
            name: 'a.txt',
            type: 'text/plain',
            size: 1,
            file: new File(['a'], 'a.txt'),
          },
        ],
        links: [],
        notice: 'sent',
      })
    })
  return { hold, release, send, key, store: () => store, show: (state: SessionState) => view.rerender(tree(state)) }
}

describe('UploadsProvider', () => {
  it('keeps the page through the end of a session while files are on their way, and not otherwise', async () => {
    const { hold, release, send, key, store } = setUp()
    expect(hold).not.toHaveBeenCalled()
    await send()
    expect(hold).toHaveBeenCalledTimes(1)
    act(() => store().drop(key))
    expect(release).toHaveBeenCalledTimes(1)
  })

  it.each<[string, SessionState]>([
    ['still signed in', signedIn],
    [
      'signing in again over a form (S8)',
      { status: 'signed_in', expired: true, me: { email: 'guest@example.test', desks: [] } },
    ],
  ])('keeps the files of a guest who is %s', async (_name, state) => {
    const { send, key, store, show } = setUp()
    await send()
    act(() => show(state))
    expect(store().get(key).run).not.toBeNull()
  })

  it.each<SessionState>([
    { status: 'signed_out', notice: 'ended' },
    { status: 'signed_out', notice: 'signed_out' },
    { status: 'no_desk', email: 'guest@example.test' },
  ])('forgets the files of a guest who is $status', async (state) => {
    const { send, key, store, show } = setUp()
    await send()
    expect(store().get(key).run).not.toBeNull()
    act(() => show(state))
    expect(store().get(key).run).toBeNull()
    expect(store().outstanding()).toBe(false)
  })
})

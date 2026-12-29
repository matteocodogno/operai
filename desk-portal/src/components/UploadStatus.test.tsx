// @vitest-environment jsdom
/** What a new ticket's page says of its files (design § S5): each line once, on the visit it is news. */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LeaveGuardContext } from '../lib/leaveGuard'
import { SessionContext, type Session } from '../lib/session'
import type { ChosenFile } from '../lib/types'
import { createUploadStore, UploadsContext, type Created } from '../lib/uploads'
import { catalogs } from '../strings'
import { LocaleProvider } from './LocaleProvider'
import { UploadStatus } from './UploadStatus'

const t = catalogs.en.newTicket
const KEY = 'ann/desk-acme/tk-1'
const FILE: ChosenFile = {
  fileId: 'f-1',
  kind: 'attachment',
  name: 'a.txt',
  type: 'text/plain',
  size: 3,
  file: new File(['abc'], 'a.txt'),
}
const never = (() => new Promise<never>(() => {})) as Session['request']

beforeEach(() => void vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))
afterEach(() => void vi.useRealTimers())

/** The line as the page holds it, over a store that has been told of a creation. */
function status(created: Pick<Created, 'notice'> & Partial<Created>, { strict = false } = {}) {
  const store = createUploadStore()
  store.created(KEY, { deskId: 'desk-acme', ticketId: 'tk-1', request: never, files: [], links: [], ...created })
  const tree = (onPage: boolean) => {
    const page = (
      <LocaleProvider>
        <SessionContext.Provider value={{ request: never } as Session}>
          <LeaveGuardContext.Provider value={{ hold: () => () => {}, confirm: async () => true }}>
            <UploadsContext.Provider value={store}>
              {onPage && (
                <UploadStatus uploadsKey={KEY} deskId="desk-acme" ticketId="tk-1" editable onLeftOut={() => {}} />
              )}
            </UploadsContext.Provider>
          </LeaveGuardContext.Provider>
        </SessionContext.Provider>
      </LocaleProvider>
    )
    return strict ? <StrictMode>{page}</StrictMode> : page
  }
  const view = render(tree(true))
  /** Leaves the ticket, then opens it again. */
  const revisit = async () => {
    await act(async () => view.rerender(tree(false)))
    await act(async () => view.rerender(tree(true)))
  }
  return { store, revisit }
}

describe('sent', () => {
  it('is confirmed with nothing to press, and takes itself away', async () => {
    vi.useFakeTimers()
    const { store } = status({ notice: 'sent' })
    expect(screen.getByText(t.sent)).toBeTruthy()
    expect(screen.queryByText(t.alreadySent)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(screen.queryByText(t.sent)).toBeNull()
    expect(store.get(KEY).notice).toBeNull()
  })
})

describe('what is said on one visit only', () => {
  it.each([
    ['sent', t.sent],
    ['already', t.alreadySent],
  ] as const)('%s is gone when the guest comes back', async (notice, line) => {
    const { revisit } = status({ notice })
    expect(screen.getByText(line)).toBeTruthy()
    await revisit()
    expect(screen.queryByText(line)).toBeNull()
  })

  // main.tsx renders in StrictMode, which mounts each effect twice.
  it('is still said under StrictMode, as the app renders', async () => {
    status({ notice: 'already' }, { strict: true })
    await act(async () => {})
    expect(screen.getByText(t.alreadySent)).toBeTruthy()
  })
})

it('says neither while nothing has been sent', () => {
  status({ notice: null })
  expect(screen.queryByText(t.sent)).toBeNull()
  expect(screen.queryByText(t.alreadySent)).toBeNull()
})

it('leaves files out on the press, so that nothing of them is left to say', async () => {
  const request = (async () => {
    throw new Error('down')
  }) as Session['request']
  const { store } = status({ notice: null, files: [FILE], request })
  await screen.findByText(t.notUploaded('a.txt'))
  await userEvent.setup().click(screen.getByRole('button', { name: t.leaveOut }))
  expect(screen.queryByText(t.notUploaded('a.txt'))).toBeNull()
  expect(store.outstanding()).toBe(false)
})

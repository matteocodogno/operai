/**
 * @vitest-environment jsdom
 *
 * The Delete meeting dialog (specs/20261104-meetings T75; design.md S3c, F14; AC-4.6, AC-5.12): says what
 * is deleted and that it cannot be undone, needs the acknowledgement, and keeps the dialog open
 * (with "Nothing was deleted") when storage is unavailable.
 */
import { formatDate } from '@operai/ui'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { en } from '../../strings'
import { ADA, GONE, fakeApi, problem, readyMeeting, scheduledMeeting } from '../../test-support/fakeApi'
import DeleteMeetingDialog from './DeleteMeetingDialog'

const session = vi.hoisted(() => ({ apiFetch: vi.fn() }))

vi.mock('shell/session', () => ({
  apiFetch: session.apiFetch,
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
}))

beforeEach(() => {
  session.apiFetch.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = en.erase.delete

const open = (meeting: ComponentProps<typeof DeleteMeetingDialog>['meeting'] = readyMeeting()) => {
  const onClose = vi.fn()
  const onDeleted = vi.fn()
  render(<DeleteMeetingDialog meeting={meeting} onClose={onClose} onDeleted={onDeleted} />)
  return { onClose, onDeleted }
}

const confirm = () => screen.getByRole('button', { name: t.confirm }) as HTMLButtonElement
const acknowledge = () => userEvent.click(screen.getByRole('checkbox', { name: t.acknowledge }))

describe('DeleteMeetingDialog', () => {
  it('names the meeting, its date and its creator, and lists what is deleted and that it cannot be undone (AC-4.6)', () => {
    open()
    const dialog = screen.getByRole('alertdialog', { name: t.title })
    expect(
      within(dialog).getByText(t.facts('Kick-off with Acme', formatDate('2026-11-03T09:30:00.000Z'), 'Ada Lovelace')),
    ).not.toBeNull()
    for (const item of t.items) expect(within(dialog).getByText(item)).not.toBeNull()
    expect(within(dialog).getByText(t.cannotUndo)).not.toBeNull()
  })

  it('names a deleted creator as "Deleted user"', () => {
    open(readyMeeting({ creator: GONE }))
    expect(screen.getByText(new RegExp(`created by ${en.erase.deletedUser}`))).not.toBeNull()
  })

  it('needs the acknowledgement: Delete is disabled until it is ticked, and nothing is sent before', async () => {
    const api = fakeApi({})
    session.apiFetch.mockImplementation(api)
    open()
    expect(confirm().disabled).toBe(true)
    await userEvent.click(confirm())
    expect(api).not.toHaveBeenCalled()

    await acknowledge()
    expect(confirm().disabled).toBe(false)
  })

  it('deletes the meeting and reports it gone', async () => {
    const api = fakeApi({ 'DELETE /meetings/:id': () => ({ status: 204 }) })
    session.apiFetch.mockImplementation(api)
    const { onDeleted } = open()
    await acknowledge()
    await userEvent.click(confirm())

    await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
    const [url, init] = api.mock.calls[0]!
    expect(new URL(String(url)).pathname).toBe('/meetings/m1')
    expect(init?.method).toBe('DELETE')
  })

  it('a meeting that is already gone (404) counts as deleted', async () => {
    session.apiFetch.mockImplementation(fakeApi({}))
    const { onDeleted } = open()
    await acknowledge()
    await userEvent.click(confirm())
    await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
  })

  it('storage unavailable keeps the dialog open and says nothing was deleted', async () => {
    session.apiFetch.mockImplementation(
      fakeApi({ 'DELETE /meetings/:id': () => ({ status: 503, body: problem(503, 'storage_unavailable') }) }),
    )
    const { onDeleted, onClose } = open()
    await acknowledge()
    await userEvent.click(confirm())

    expect(await screen.findByText(en.common.errors.storage_unavailable)).not.toBeNull()
    expect(en.common.errors.storage_unavailable).toBe('Nothing was deleted. Try again.')
    expect(onDeleted).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: t.title })).not.toBeNull()
  })

  it('a refusal (the creator was frozen meanwhile) shows its message and can be retried', async () => {
    let refuse = true
    session.apiFetch.mockImplementation(
      fakeApi({
        'DELETE /meetings/:id': () => (refuse ? { status: 403, body: problem(403, 'frozen') } : { status: 204 }),
      }),
    )
    const { onDeleted } = open()
    await acknowledge()
    await userEvent.click(confirm())
    expect(await screen.findByText(en.common.errors.frozen)).not.toBeNull()

    refuse = false
    await userEvent.click(confirm())
    await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
  })

  it('cannot be sent twice while it runs', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const api = fakeApi({
      'DELETE /meetings/:id': async () => {
        await gate
        return { status: 204 }
      },
    })
    session.apiFetch.mockImplementation(api)
    open()
    await acknowledge()
    await userEvent.click(confirm())
    await userEvent.click(screen.getByRole('button', { name: t.busy }))
    expect(api).toHaveBeenCalledTimes(1)
    release()
  })

  it('Cancel closes without a request', async () => {
    const api = fakeApi({})
    session.apiFetch.mockImplementation(api)
    const { onClose } = open(readyMeeting({ creator: ADA }))
    await userEvent.click(screen.getByRole('button', { name: en.common.cancel }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(api).not.toHaveBeenCalled()
  })
  describe('a scheduled meeting (AC-4.4, D14, A3)', () => {
    const calendarLine = en.meeting.delete.calendarLine

    // The fixtures plan 2026-12-01 09:00 to 10:00; "now" is fixed so past and future do not depend on the clock.
    const at = (iso: string) => vi.useFakeTimers({ now: new Date(iso), toFake: ['Date'] })

    it('a future scheduled draft says its calendar event is cancelled and Google tells the invitees', () => {
      at('2026-11-26T12:00:00.000Z')
      open(scheduledMeeting())
      const dialog = screen.getByRole('alertdialog', { name: t.title })
      expect(within(dialog).getByText(calendarLine)).not.toBeNull()
      expect(within(dialog).getByText(t.cannotUndo)).not.toBeNull()
    })

    it('a scheduled draft whose planned end has passed shows no calendar line', () => {
      at('2026-12-01T10:00:00.000Z')
      open(scheduledMeeting())
      expect(screen.queryByText(calendarLine)).toBeNull()
    })

    it('a scheduled meeting that is no longer a draft shows no calendar line', () => {
      at('2026-11-26T12:00:00.000Z')
      for (const status of ['ready', 'processing', 'recording', 'cancelled'] as const) {
        const { unmount } = render(
          <DeleteMeetingDialog meeting={scheduledMeeting({ status })} onClose={vi.fn()} onDeleted={vi.fn()} />,
        )
        expect(screen.queryByText(calendarLine)).toBeNull()
        unmount()
      }
    })

    it('an unscheduled draft, and a row that does not carry the schedule, show no calendar line', () => {
      at('2026-11-26T12:00:00.000Z')
      const { unmount } = render(
        <DeleteMeetingDialog meeting={readyMeeting({ status: 'draft' })} onClose={vi.fn()} onDeleted={vi.fn()} />,
      )
      expect(screen.queryByText(calendarLine)).toBeNull()
      unmount()
      open({ id: 'm1', title: 'Kick-off with Acme', startsAt: '2026-12-01T09:00:00.000Z', creator: ADA })
      expect(screen.queryByText(calendarLine)).toBeNull()
    })

    it.each([
      [503, 'calendar_unavailable'],
      [502, 'calendar_refused'],
    ])('a %s %s keeps the dialog open and says nothing was deleted (A3)', async (status, code) => {
      at('2026-11-26T12:00:00.000Z')
      session.apiFetch.mockImplementation(
        fakeApi({ 'DELETE /meetings/:id': () => ({ status, body: problem(status, code) }) }),
      )
      const { onDeleted, onClose } = open(scheduledMeeting())
      await acknowledge()
      await userEvent.click(confirm())

      expect(await screen.findByText(en.meeting.delete.calendarFailed)).not.toBeNull()
      expect(en.meeting.delete.calendarFailed).toContain('Nothing was deleted')
      expect(onDeleted).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByRole('alertdialog', { name: t.title })).not.toBeNull()
    })

    it('the erase path words a Google failure the same way even without the schedule on the row (A8)', async () => {
      session.apiFetch.mockImplementation(
        fakeApi({ 'DELETE /meetings/:id': () => ({ status: 503, body: problem(503, 'calendar_unavailable') }) }),
      )
      const { onDeleted } = open({ id: 'm1', title: 'Kick-off', startsAt: '2026-12-01T09:00:00.000Z', creator: ADA })
      await acknowledge()
      await userEvent.click(confirm())
      expect(await screen.findByText(en.meeting.delete.calendarFailed)).not.toBeNull()
      expect(onDeleted).not.toHaveBeenCalled()
    })

    it('after a failure a retry deletes the meeting', async () => {
      at('2026-11-26T12:00:00.000Z')
      let failing = true
      session.apiFetch.mockImplementation(
        fakeApi({
          'DELETE /meetings/:id': () =>
            failing ? { status: 503, body: problem(503, 'calendar_unavailable') } : { status: 204 },
        }),
      )
      const { onDeleted } = open(scheduledMeeting())
      await acknowledge()
      await userEvent.click(confirm())
      expect(await screen.findByText(en.meeting.delete.calendarFailed)).not.toBeNull()
      failing = false
      await userEvent.click(confirm())
      await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
    })
  })
})

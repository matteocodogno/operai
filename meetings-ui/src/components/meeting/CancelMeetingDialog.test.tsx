/**
 * @vitest-environment jsdom
 *
 * The Cancel meeting dialog (specs/20261126-meeting-scheduling T45; design.md F6, S3c; AC-4.3, A3): one cancel on
 * confirm, "Keep meeting" closes without a request, and a Google failure keeps the dialog open with "The meeting was
 * not cancelled".
 */
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '../../strings'
import { cancelledMeeting, fakeApi, problem } from '../../test-support/fakeApi'
import CancelMeetingDialog from './CancelMeetingDialog'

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
})

const t = en.meeting.cancel

const open = () => {
  const onCancelled = vi.fn()
  const onClose = vi.fn()
  const onStale = vi.fn()
  render(<CancelMeetingDialog meetingId="m1" onCancelled={onCancelled} onClose={onClose} onStale={onStale} />)
  return { onCancelled, onClose, onStale }
}

const confirm = () => screen.getByRole('button', { name: t.action }) as HTMLButtonElement

describe('CancelMeetingDialog', () => {
  it('asks the question, says what happens and offers "Keep meeting" instead of "Cancel"', () => {
    open()
    const dialog = screen.getByRole('alertdialog', { name: t.title })
    expect(dialog.textContent).toContain(t.body)
    expect(screen.getByRole('button', { name: t.keep })).not.toBeNull()
    expect(screen.queryByRole('button', { name: en.common.cancel })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('confirm calls cancel once and reports the cancelled meeting (AC-4.3)', async () => {
    const api = fakeApi({ 'POST /meetings/:id/cancel': () => ({ status: 200, body: cancelledMeeting({ id: 'm1' }) }) })
    session.apiFetch.mockImplementation(api)
    const { onCancelled, onClose } = open()
    await userEvent.click(confirm())

    await vi.waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1))
    expect(onCancelled.mock.calls[0]![0]).toMatchObject({ id: 'm1', status: 'cancelled' })
    expect(api).toHaveBeenCalledTimes(1)
    const [url, init] = api.mock.calls[0]!
    expect(new URL(String(url)).pathname).toBe('/meetings/m1/cancel')
    expect(init?.method).toBe('POST')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('cannot be sent twice while it runs', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const api = fakeApi({
      'POST /meetings/:id/cancel': async () => {
        await gate
        return { status: 200, body: cancelledMeeting({ id: 'm1' }) }
      },
    })
    session.apiFetch.mockImplementation(api)
    open()
    await userEvent.click(confirm())
    await userEvent.click(screen.getByRole('button', { name: t.busy }))
    expect(api).toHaveBeenCalledTimes(1)
    release()
  })

  it.each([
    [503, 'calendar_unavailable'],
    [502, 'calendar_refused'],
  ])('a %s %s keeps the dialog open and says the meeting was not cancelled (A3)', async (status, code) => {
    session.apiFetch.mockImplementation(
      fakeApi({ 'POST /meetings/:id/cancel': () => ({ status, body: problem(status, code) }) }),
    )
    const { onCancelled, onClose } = open()
    await userEvent.click(confirm())

    expect(await screen.findByText(t.failed)).not.toBeNull()
    expect(t.failed).toContain('The meeting was not cancelled')
    expect(onCancelled).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: t.title })).not.toBeNull()
    expect(confirm().disabled).toBe(false)
  })

  it('can be tried again after a failure, and the retry cancels', async () => {
    let failing = true
    const api = fakeApi({
      'POST /meetings/:id/cancel': () =>
        failing
          ? { status: 503, body: problem(503, 'calendar_unavailable') }
          : { status: 200, body: cancelledMeeting({ id: 'm1' }) },
    })
    session.apiFetch.mockImplementation(api)
    const { onCancelled } = open()
    await userEvent.click(confirm())
    expect(await screen.findByText(t.failed)).not.toBeNull()

    failing = false
    await userEvent.click(confirm())
    await vi.waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1))
    expect(api).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(t.failed)).toBeNull()
  })

  it('a meeting that is already cancelled shows its message and tells the page it is out of date', async () => {
    session.apiFetch.mockImplementation(
      fakeApi({ 'POST /meetings/:id/cancel': () => ({ status: 409, body: problem(409, 'already_cancelled') }) }),
    )
    const { onCancelled, onStale } = open()
    await userEvent.click(confirm())

    expect(await screen.findByText(en.schedule.errors.codes.already_cancelled)).not.toBeNull()
    expect(onStale).toHaveBeenCalledTimes(1)
    expect(onCancelled).not.toHaveBeenCalled()
  })

  it('a refusal that is not a stale page (the creator was frozen) shows its message and does not call onStale', async () => {
    session.apiFetch.mockImplementation(
      fakeApi({ 'POST /meetings/:id/cancel': () => ({ status: 403, body: problem(403, 'frozen') }) }),
    )
    const { onStale } = open()
    await userEvent.click(confirm())
    expect(await screen.findByText(en.common.errors.frozen)).not.toBeNull()
    expect(onStale).not.toHaveBeenCalled()
  })

  it('"Keep meeting" closes without a request', async () => {
    const api = fakeApi({})
    session.apiFetch.mockImplementation(api)
    const { onClose, onCancelled } = open()
    await userEvent.click(screen.getByRole('button', { name: t.keep }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onCancelled).not.toHaveBeenCalled()
    expect(api).not.toHaveBeenCalled()
  })
})

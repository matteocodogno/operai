/**
 * @vitest-environment jsdom
 *
 * useScheduleState (specs/20261126-meeting-scheduling T47; design.md F8; AC-5.1 to AC-5.4): the 60 s read of
 * `schedule-state`, its tag, what it announces and when it stops, with fake timers.
 */
import { formatDateTimeRange } from '@operai/ui'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '../strings'
import { PLANNED_END, PLANNED_START, cancelledMeeting, scheduleState, scheduledMeeting } from '../test-support/fakeApi'
import type { Meeting } from '../lib/types'
import { FAILURES_BEFORE_WARNING, SCHEDULE_POLL_MS, WATCH_AFTER_END_MS, useScheduleState } from './useScheduleState'

const api = vi.hoisted(() => ({ getScheduleState: vi.fn(), getMeeting: vi.fn() }))
vi.mock('../lib/meetingsApi', () => ({ getScheduleState: api.getScheduleState, getMeeting: api.getMeeting }))

const NOW = '2026-11-30T09:00:00.000Z'
const NEW_START = '2026-12-02T14:00:00.000Z'
const NEW_END = '2026-12-02T15:30:00.000Z'

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

/** The same meeting after Google moved it: a later schedule version and sync. */
const moved = (overrides: Partial<Meeting> = {}): Meeting => {
  const base = scheduledMeeting()
  return scheduledMeeting({
    startsAt: NEW_START,
    plannedStart: NEW_START,
    plannedEnd: NEW_END,
    schedule: { ...base.schedule!, version: 1, plannedStart: NEW_START, plannedEnd: NEW_END, lastSyncedAt: '2026-11-30T09:01:00.000Z' },
    ...overrides,
  })
}

const stateOf = (next: Meeting) =>
  scheduleState({
    status: next.status,
    plannedStart: next.schedule!.plannedStart,
    plannedEnd: next.schedule!.plannedEnd,
    title: next.title,
    scheduleVersion: next.schedule!.version,
    lastSyncedAt: next.schedule!.lastSyncedAt,
  })

const mount = (meeting: Meeting = scheduledMeeting(), enabled = true) => {
  const replace = vi.fn()
  const view = renderHook((props: { meeting: Meeting; enabled: boolean }) => useScheduleState({ ...props, replace }), {
    initialProps: { meeting, enabled },
  })
  return { replace, ...view }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(NOW))
  api.getScheduleState.mockReset()
  api.getMeeting.mockReset()
  api.getScheduleState.mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

describe('useScheduleState: cadence and the tag', () => {
  it('reads nothing at mount, then once a minute with the tag of what the page shows (AC-5.1)', async () => {
    const meeting = scheduledMeeting()
    mount(meeting)
    await flush()
    expect(api.getScheduleState).not.toHaveBeenCalled()

    await flush(SCHEDULE_POLL_MS - 1)
    expect(api.getScheduleState).not.toHaveBeenCalled()
    await flush(1)
    expect(api.getScheduleState).toHaveBeenCalledTimes(1)
    const [id, previous, init] = api.getScheduleState.mock.calls[0]!
    expect(id).toBe('m1')
    expect(previous).toEqual({ scheduleVersion: meeting.schedule!.version, lastSyncedAt: meeting.schedule!.lastSyncedAt })
    expect(init.signal).toBeInstanceOf(AbortSignal)

    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(2)
  })

  it('a 304 changes nothing: no replace, no announcement, no warning (AC-5.1)', async () => {
    const { replace, result } = mount()
    await flush(SCHEDULE_POLL_MS * 3)
    expect(api.getScheduleState).toHaveBeenCalledTimes(3)
    expect(api.getMeeting).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.announcement).toBe('')
    expect(result.current.failed).toBe(false)
  })

  it('a 200 that shows nothing new is remembered, so the next read carries its tag', async () => {
    const same = scheduleState({ scheduleVersion: 0, lastSyncedAt: '2026-11-26T08:00:00.000Z' })
    // Same content as the page, a different tag: only the sync stamp's format differs.
    api.getScheduleState.mockResolvedValueOnce({ ...same, lastSyncedAt: '2026-11-26T08:00:00Z' })
    const { replace } = mount()
    await flush(SCHEDULE_POLL_MS)
    expect(api.getMeeting).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState.mock.calls[1]![1]).toEqual({ scheduleVersion: 0, lastSyncedAt: '2026-11-26T08:00:00Z' })
  })
})

describe('useScheduleState: what Google changed (AC-5.1 to AC-5.4)', () => {
  it('a moved planned time re-reads the meeting, replaces it and announces the new range (AC-5.1)', async () => {
    const next = moved()
    api.getScheduleState.mockResolvedValueOnce(stateOf(next))
    api.getMeeting.mockResolvedValueOnce(next)
    const { replace, result } = mount()
    await flush(SCHEDULE_POLL_MS)

    expect(api.getMeeting).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(next)
    expect(result.current.announcement).toBe(en.meeting.polling.timeChanged(formatDateTimeRange(NEW_START, NEW_END)))
  })

  it('a changed title is announced (AC-5.3)', async () => {
    const next = moved({ title: 'Kick-off, moved to Brera' })
    next.schedule = { ...next.schedule!, plannedStart: PLANNED_START, plannedEnd: PLANNED_END }
    api.getScheduleState.mockResolvedValueOnce(stateOf(next))
    api.getMeeting.mockResolvedValueOnce(next)
    const { result } = mount()
    await flush(SCHEDULE_POLL_MS)
    expect(result.current.announcement).toBe(en.meeting.polling.titleChanged('Kick-off, moved to Brera'))
  })

  it('a time and a title together are both said', async () => {
    const next = moved({ title: 'Renamed' })
    api.getScheduleState.mockResolvedValueOnce(stateOf(next))
    api.getMeeting.mockResolvedValueOnce(next)
    const { result } = mount()
    await flush(SCHEDULE_POLL_MS)
    expect(result.current.announcement).toContain(en.meeting.polling.timeChanged(formatDateTimeRange(NEW_START, NEW_END)))
    expect(result.current.announcement).toContain(en.meeting.polling.titleChanged('Renamed'))
  })

  it('a cancellation replaces the meeting with the cancelled one and says so (AC-5.2)', async () => {
    const next = cancelledMeeting({ cancelled: { at: NOW, via: 'google' } })
    api.getScheduleState.mockResolvedValueOnce(stateOf(next))
    api.getMeeting.mockResolvedValueOnce(next)
    const { replace, result } = mount()
    await flush(SCHEDULE_POLL_MS)
    expect(replace).toHaveBeenCalledWith(next)
    expect(result.current.announcement).toBe(en.meeting.polling.cancelled)
  })

  it('a changed answer updates in place and announces nothing (AC-5.4)', async () => {
    const base = scheduledMeeting()
    const next = scheduledMeeting({
      schedule: { ...base.schedule!, version: 1, lastSyncedAt: '2026-11-30T09:01:00.000Z' },
      participants: base.participants.map((participant) =>
        participant.id === 'p2' ? { ...participant, answer: 'accepted' as const } : participant,
      ),
    })
    api.getScheduleState.mockResolvedValueOnce({
      ...stateOf(next),
      answers: [
        { participantId: 'p1', answer: 'accepted' },
        { participantId: 'p2', answer: 'accepted' },
      ],
    })
    api.getMeeting.mockResolvedValueOnce(next)
    const { replace, result } = mount()
    await flush(SCHEDULE_POLL_MS)
    expect(replace).toHaveBeenCalledWith(next)
    expect(result.current.announcement).toBe('')
  })

  it('compares with the page as it is when the answer arrives: a meeting already cancelled by its creator is not announced', async () => {
    const next = cancelledMeeting()
    let release: (state: ReturnType<typeof stateOf>) => void = () => undefined
    api.getScheduleState.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    api.getMeeting.mockResolvedValueOnce(next)
    const { replace, result, rerender } = mount()
    await flush(SCHEDULE_POLL_MS)

    // The creator cancelled from the dialog while the read was in flight: the page already shows it.
    rerender({ meeting: next, enabled: false })
    release(stateOf(next))
    await flush()
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.announcement).toBe('')
  })

  it('a failed re-read changes nothing, counts as a failure and is retried by the next poll with the same tag', async () => {
    const next = moved()
    api.getScheduleState.mockResolvedValue(stateOf(next))
    api.getMeeting.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(next)
    const { replace, result } = mount()
    await flush(SCHEDULE_POLL_MS)
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.announcement).toBe('')

    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState.mock.calls[1]![1]).toEqual(api.getScheduleState.mock.calls[0]![1])
    expect(replace).toHaveBeenCalledWith(next)
    expect(result.current.announcement).not.toBe('')
    expect(result.current.failed).toBe(false)
  })
})

describe('useScheduleState: when it reads', () => {
  it('reads nothing while the tab is hidden, and when it shows again after a minute reads at once (AC-5.1)', async () => {
    mount()
    await flush(30_000)
    setHidden(true)
    await flush(SCHEDULE_POLL_MS * 3)
    expect(api.getScheduleState).not.toHaveBeenCalled()

    setHidden(false)
    await flush()
    expect(api.getScheduleState).toHaveBeenCalledTimes(1)
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(2)
  })

  it('a tab that shows again within the minute waits out the rest of it', async () => {
    mount()
    await flush(20_000)
    setHidden(true)
    await flush(5_000)
    setHidden(false)
    await flush(SCHEDULE_POLL_MS - 25_000 - 1)
    expect(api.getScheduleState).not.toHaveBeenCalled()
    await flush(1)
    expect(api.getScheduleState).toHaveBeenCalledTimes(1)
  })

  it('reads nothing while disabled (a dialog is open, not a followed draft) and resumes when enabled again', async () => {
    const { rerender } = mount(scheduledMeeting(), false)
    await flush(SCHEDULE_POLL_MS * 2)
    expect(api.getScheduleState).not.toHaveBeenCalled()

    rerender({ meeting: scheduledMeeting(), enabled: true })
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(1)
  })

  it('aborts a read in flight when it is disabled, and ignores its answer', async () => {
    let signal: AbortSignal | undefined
    let release: (state: ReturnType<typeof stateOf>) => void = () => undefined
    api.getScheduleState.mockImplementationOnce((_id: string, _previous: unknown, init: { signal: AbortSignal }) => {
      signal = init.signal
      return new Promise((resolve) => (release = resolve))
    })
    const { replace, rerender, result } = mount()
    await flush(SCHEDULE_POLL_MS)
    rerender({ meeting: scheduledMeeting(), enabled: false })
    expect(signal?.aborted).toBe(true)
    release(stateOf(moved()))
    await flush()
    expect(api.getMeeting).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.announcement).toBe('')
  })

  it('does not read the meeting that is no longer scheduled or no longer a draft', async () => {
    const { rerender } = mount()
    rerender({ meeting: scheduledMeeting({ status: 'ready' }), enabled: true })
    await flush(SCHEDULE_POLL_MS * 2)
    expect(api.getScheduleState).not.toHaveBeenCalled()
  })

  it('reads nothing for a meeting whose planned end is more than a day past (F8)', async () => {
    vi.setSystemTime(new Date(Date.parse(PLANNED_END) + WATCH_AFTER_END_MS + 1000))
    mount()
    await flush(SCHEDULE_POLL_MS * 2)
    expect(api.getScheduleState).not.toHaveBeenCalled()
  })

  it('stops by itself when the day after the end passes while the page is open', async () => {
    vi.setSystemTime(new Date(Date.parse(PLANNED_END) + WATCH_AFTER_END_MS - SCHEDULE_POLL_MS * 2 - 1000))
    mount()
    await flush(SCHEDULE_POLL_MS)
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(2)
    await flush(SCHEDULE_POLL_MS * 5)
    expect(api.getScheduleState).toHaveBeenCalledTimes(2)
  })

  it('still reads up to the last moment of that day', async () => {
    vi.setSystemTime(new Date(Date.parse(PLANNED_END) + WATCH_AFTER_END_MS - SCHEDULE_POLL_MS))
    mount()
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(1)
  })

  it('reads nothing after unmount', async () => {
    const { unmount } = mount()
    unmount()
    await flush(SCHEDULE_POLL_MS * 2)
    expect(api.getScheduleState).not.toHaveBeenCalled()
  })

  it('a re-read does not start a second one while the first is in flight', async () => {
    let release: (state: null) => void = () => undefined
    api.getScheduleState.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    mount()
    await flush(SCHEDULE_POLL_MS)
    setHidden(true)
    setHidden(false)
    await flush(SCHEDULE_POLL_MS * 2)
    expect(api.getScheduleState).toHaveBeenCalledTimes(1)
    release(null)
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(2)
  })
})

describe('useScheduleState: failures', () => {
  it(`warns at the ${FAILURES_BEFORE_WARNING}rd failure in a row, not before`, async () => {
    api.getScheduleState.mockRejectedValue(new Error('network'))
    const { result } = mount()
    await flush(SCHEDULE_POLL_MS)
    await flush(SCHEDULE_POLL_MS)
    expect(result.current.failed).toBe(false)
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(3)
    expect(result.current.failed).toBe(true)
  })

  it('a success in between starts the count again, and one after the warning clears it', async () => {
    api.getScheduleState
      .mockRejectedValueOnce(new Error('1'))
      .mockRejectedValueOnce(new Error('2'))
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('3'))
      .mockRejectedValueOnce(new Error('4'))
      .mockRejectedValueOnce(new Error('5'))
      .mockResolvedValueOnce(null)
    const { result } = mount()
    await flush(SCHEDULE_POLL_MS * 5)
    expect(result.current.failed).toBe(false)
    await flush(SCHEDULE_POLL_MS)
    expect(result.current.failed).toBe(true)
    await flush(SCHEDULE_POLL_MS)
    expect(result.current.failed).toBe(false)
  })

  it('keeps polling after the warning, and Retry reads at once', async () => {
    api.getScheduleState.mockRejectedValue(new Error('network'))
    const { result } = mount()
    await flush(SCHEDULE_POLL_MS * 3)
    expect(result.current.failed).toBe(true)

    api.getScheduleState.mockResolvedValue(null)
    act(() => result.current.retry())
    await flush()
    expect(api.getScheduleState).toHaveBeenCalledTimes(4)
    expect(result.current.failed).toBe(false)
    // …and the minute restarts from that read.
    await flush(SCHEDULE_POLL_MS)
    expect(api.getScheduleState).toHaveBeenCalledTimes(5)
  })

  it('a failed read never touches the page: no replace, no announcement', async () => {
    api.getScheduleState.mockRejectedValue(new Error('network'))
    const { replace, result } = mount()
    await flush(SCHEDULE_POLL_MS * 4)
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.announcement).toBe('')
  })
})

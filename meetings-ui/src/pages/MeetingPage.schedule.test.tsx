/**
 * @vitest-environment jsdom
 *
 * The meeting page of a scheduled or cancelled meeting (specs/20261126-meeting-scheduling T46; design.md S2, F6, F9;
 * AC-2.5, AC-4.5, AC-4.6, AC-4.7, AC-5.4, AC-5.5, AC-7.2, AC-10.2): the Scheduled badge and the planned range, the
 * actions that follow the server's `can` flags, the Calendar fact, the answers of the invitees, the Cancel meeting
 * dialog and the read-only cancelled state.
 */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { formatDateTimeRange } from '@operai/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter, createMyMeetingsRouter } from '../router'
import { en } from '../strings'
import {
  CAN_CREATOR_DRAFT,
  CAN_NONE,
  GRACE,
  PLANNED_END,
  PLANNED_START,
  cancelledMeeting,
  crmDealHost,
  fakeApi,
  hostView,
  meeting,
  problem,
  readyMeeting,
  scheduleRoutes,
  scheduledMeeting,
} from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
import type { Meeting } from '../lib/types'

const session = vi.hoisted(() => ({ apiFetch: vi.fn(), navigateSuite: vi.fn() }))

vi.mock('shell/session', () => ({
  apiFetch: session.apiFetch,
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  navigateSuite: session.navigateSuite,
  registerNavigationBlocker: () => () => undefined,
  usePermissions: () => ({ epoch: 0, apps: ['meetings'], roles: [], departments: [], permissions: [] }),
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))

// The cards other tasks own: stubs that only say they were mounted.
vi.mock('../components/meeting/ConsentCard', () => ({ default: () => <div data-testid="stub-consent" /> }))
vi.mock('../components/meeting/RecordingPanel', () => ({ default: () => <div data-testid="stub-recording" /> }))
vi.mock('../components/meeting/UploadCard', () => ({ default: () => <div data-testid="stub-upload" /> }))
vi.mock('../components/meeting/TextCard', () => ({ default: () => <div data-testid="stub-text" /> }))
vi.mock('../components/agenda/AgendaCard', () => ({ default: () => <div data-testid="stub-agenda" /> }))
// They say whether the page asked them to be read-only (the cards' own behaviour is tested beside them).
vi.mock('../components/attachments/AttachmentsCard', () => ({
  default: ({ readOnly }: { readOnly?: boolean }) => <div data-testid="stub-attachments" data-read-only={String(readOnly === true)} />,
}))
vi.mock('../components/notes/NotesCard', () => ({
  default: ({ readOnly }: { readOnly?: boolean }) => <div data-testid="stub-notes" data-read-only={String(readOnly === true)} />,
}))
vi.mock('../components/summaries/SummariesPanel', () => ({ default: () => <div data-testid="stub-summaries" /> }))
vi.mock('../components/transcript/TranscriptView', () => ({ default: () => <div data-testid="stub-transcript" /> }))

beforeEach(() => {
  window.scrollTo = () => undefined
  session.apiFetch.mockReset()
  session.navigateSuite.mockReset()
})

afterEach(() => {
  cleanup()
})

type Routes = Record<string, FakeHandler>

const serve = (initial: Meeting | (() => Meeting), extra: Routes = {}) => {
  const read = typeof initial === 'function' ? initial : () => initial
  const api = fakeApi({
    'GET /meetings/:id': () => ({ status: 200, body: read() }),
    'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }),
    'GET /meetings/:id/conversation': () => ({ status: 200, body: { turns: [] } }),
    ...extra,
  })
  session.apiFetch.mockImplementation(api)
  return api
}

const loaded = async (url = '/meetings/m/m1', mine = false, state?: Record<string, unknown>) => {
  const history = createMemoryHistory({ initialEntries: [url] })
  if (state !== undefined) history.replace(url, state)
  const router = mine
    ? createMyMeetingsRouter('/my-meetings', undefined, history)
    : createAppRouter('/meetings', undefined, history)
  render(<RouterProvider router={router} />)
  await router.load()
  await screen.findByTestId('meetings-meeting-page')
  await vi.waitFor(() => expect(screen.queryByTestId('meetings-loading')).toBeNull())
  return router
}

const calls = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.mock.calls.filter(([url, init]) => new URL(String(url)).pathname === path && (init?.method ?? 'GET') === method)

const heading = () => screen.getByRole('heading', { level: 2 })
const t = en.meeting

describe('MeetingPage: a scheduled draft (S2)', () => {
  it('shows Scheduled beside Draft and the planned range instead of a single date-time', async () => {
    serve(scheduledMeeting())
    await loaded()

    const header = heading().closest('header') ?? heading().parentElement!.parentElement!
    expect(within(header).getByText(en.common.status.meeting.draft)).not.toBeNull()
    expect(within(header).getByText(t.scheduled)).not.toBeNull()
    expect(header.textContent).toContain(formatDateTimeRange(PLANNED_START, PLANNED_END))
  })

  it('offers Edit schedule, Cancel meeting and Delete to the creator, and not Edit details (AC-4.5)', async () => {
    serve(scheduledMeeting())
    await loaded()

    const edit = screen.getByRole('link', { name: en.schedule.heading.edit })
    expect(edit.getAttribute('href')).toBe('/meetings/m/m1/schedule')
    expect(screen.getByRole('button', { name: t.cancel.action })).not.toBeNull()
    expect(screen.getByRole('button', { name: t.actions.deleteMeeting })).not.toBeNull()
    expect(screen.queryByRole('button', { name: t.actions.editDetails })).toBeNull()
    expect(screen.queryByRole('link', { name: en.schedule.addToCalendar })).toBeNull()
  })

  it('Edit schedule goes through the shell router and reaches the same page from My meetings', async () => {
    serve(scheduledMeeting())
    await loaded('/my-meetings/m/m1', true)

    const edit = screen.getByRole('link', { name: en.schedule.heading.edit })
    expect(edit.getAttribute('href')).toBe('/meetings/m/m1/schedule')
    await userEvent.click(edit)
    expect(session.navigateSuite).toHaveBeenCalledWith('/meetings/m/m1/schedule')
  })

  it('offers none of the schedule actions to someone who may not (every flag false)', async () => {
    serve(scheduledMeeting({ role: 'participant', can: CAN_NONE }))
    await loaded()

    expect(screen.queryByRole('link', { name: en.schedule.heading.edit })).toBeNull()
    expect(screen.queryByRole('button', { name: t.cancel.action })).toBeNull()
    expect(screen.queryByRole('button', { name: t.actions.deleteMeeting })).toBeNull()
    // Still shown as scheduled.
    expect(screen.getByText(t.scheduled)).not.toBeNull()
  })

  it('a scheduled draft is captured like any draft: the capture panel is still there (AC-3.4)', async () => {
    serve(scheduledMeeting())
    await loaded()
    expect(screen.getByTestId('stub-consent')).not.toBeNull()
  })

  it('confirms "Meeting scheduled" where the schedule page sent the person (F1)', async () => {
    serve(scheduledMeeting())
    await loaded('/meetings/m/m1', false, { meetingScheduled: true })
    expect(screen.getByText(en.schedule.saved.created)).not.toBeNull()
    expect(screen.queryByText(t.saved.created)).toBeNull()
  })

  it('confirms "Schedule updated" after an edit was saved, and puts focus on the heading like the other confirmations', async () => {
    serve(scheduledMeeting())
    await loaded('/meetings/m/m1', false, { meetingScheduleUpdated: true })
    expect(screen.getByTestId('meetings-saved').textContent).toBe(en.schedule.saved.updated)
    expect(screen.queryByText(en.schedule.saved.created)).toBeNull()
    expect(screen.queryByText(t.saved.created)).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('says nothing of the kind without the history state (a reload or a link)', async () => {
    serve(scheduledMeeting())
    await loaded()
    expect(screen.queryByTestId('meetings-saved')).toBeNull()
  })

  it('keeps "Meeting created" for the new-meeting page', async () => {
    serve(meeting())
    await loaded('/meetings/m/m1', false, { meetingCreated: true })
    expect(screen.getByText(t.saved.created)).not.toBeNull()
  })
})

describe('MeetingPage: Add to calendar (AC-7.2)', () => {
  it('a hosted unscheduled draft offers Add to calendar next to Edit details and Delete', async () => {
    serve(meeting({ host: hostView(), can: { ...CAN_CREATOR_DRAFT, addToCalendar: true } }))
    await loaded()

    const add = screen.getByRole('link', { name: en.schedule.addToCalendar })
    expect(add.getAttribute('href')).toBe('/meetings/m/m1/schedule')
    expect(screen.getByRole('button', { name: t.actions.editDetails })).not.toBeNull()
    expect(screen.getByRole('button', { name: t.actions.deleteMeeting })).not.toBeNull()
    expect(screen.queryByText(t.scheduled)).toBeNull()
  })

  it('is absent without the flag: a standalone draft, or a caller who is not the creator', async () => {
    serve(meeting({ host: hostView(), can: CAN_CREATOR_DRAFT }))
    await loaded()
    expect(screen.queryByRole('link', { name: en.schedule.addToCalendar })).toBeNull()
  })
})

describe('MeetingPage: Details of a scheduled meeting (S2)', () => {
  it('shows Planned time as a range and the Calendar fact with the organiser', async () => {
    serve(scheduledMeeting())
    await loaded()

    const card = screen.getByTestId('meetings-details-card')
    expect(within(card).getByText(t.details.plannedTime)).not.toBeNull()
    expect(within(card).queryByText(t.details.facts.date)).toBeNull()
    expect(card.textContent).toContain(formatDateTimeRange(PLANNED_START, PLANNED_END))
    expect(within(card).getByText(t.details.calendar)).not.toBeNull()
    expect(card.textContent).toContain(t.details.calendarEvent('Ada Lovelace'))
    expect(card.textContent).not.toContain(t.details.eventDetached)
  })

  it('an unscheduled meeting keeps Date and time and has no Calendar fact', async () => {
    serve(meeting())
    await loaded()
    const card = screen.getByTestId('meetings-details-card')
    expect(within(card).getByText(t.details.facts.date)).not.toBeNull()
    expect(within(card).queryByText(t.details.calendar)).toBeNull()
    expect(within(card).queryByText(t.details.plannedTime)).toBeNull()
  })

  it('a recorded scheduled meeting says the event no longer follows it, and has no schedule action (AC-4.6)', async () => {
    const base = scheduledMeeting()
    serve(
      readyMeeting({
        ...base,
        status: 'ready',
        schedule: { ...base.schedule!, following: false },
        can: { ...CAN_NONE, deleteMeeting: true },
      }),
    )
    await loaded()

    const card = screen.getByTestId('meetings-details-card')
    expect(card.textContent).toContain(t.details.eventDetached)
    expect(screen.queryByRole('link', { name: en.schedule.heading.edit })).toBeNull()
    expect(screen.queryByRole('button', { name: t.cancel.action })).toBeNull()
    expect(screen.queryByRole('link', { name: en.schedule.addToCalendar })).toBeNull()
    expect(screen.getByRole('button', { name: t.actions.deleteMeeting })).not.toBeNull()
  })
})

describe('MeetingPage: the people of a scheduled meeting (AC-2.5, AC-5.4, AC-5.5)', () => {
  const people = () =>
    scheduledMeeting({
      participants: [
        { id: 'p1', kind: 'operai', person: GRACE, answer: 'accepted' },
        { id: 'p2', kind: 'external', name: 'Marie Curie', organisation: 'Acme', email: 'marie@acme.example', answer: 'noAnswer' },
        { id: 'p3', kind: 'external', name: 'Niels Bohr', organisation: null, email: 'niels@lab.example', answer: 'declined' },
        { id: 'p4', kind: 'operai', person: { id: 'u-alan', name: 'Alan Turing', status: 'active' }, answer: 'tentative' },
      ],
    })

  it('shows each answer as text with a glyph and a hidden "Answer:" prefix, "No answer" included', async () => {
    serve(people())
    await loaded()

    const card = screen.getByTestId('meetings-participants-card')
    const rows = within(card).getAllByRole('listitem')
    const row = (name: string) => rows.find((item) => item.textContent?.includes(name))!

    const accepted = within(row('Grace Hopper')).getByTestId('meetings-participant-answer')
    expect(accepted.textContent).toContain(`${en.participants.answer.prefix} ${en.participants.answer.accepted}`)
    expect(accepted.querySelector('svg')).not.toBeNull()
    expect(accepted.querySelector('.sr-only')?.textContent).toContain(en.participants.answer.prefix)

    expect(within(row('Marie Curie')).getByTestId('meetings-participant-answer').textContent).toContain(
      en.participants.answer.none,
    )
    expect(within(row('Niels Bohr')).getByTestId('meetings-participant-answer').textContent).toContain(
      en.participants.answer.declined,
    )
    expect(within(row('Alan Turing')).getByTestId('meetings-participant-answer').textContent).toContain(
      en.participants.answer.tentative,
    )
  })

  it('the organiser row shows no answer', async () => {
    serve(people())
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    const creator = within(card)
      .getAllByRole('listitem')
      .find((item) => item.textContent?.includes(en.participants.card.creatorBadge))!
    expect(within(creator).queryByTestId('meetings-participant-answer')).toBeNull()
  })

  it('shows an external email and never an Operai person email', async () => {
    serve(people())
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(card.textContent).toContain('marie@acme.example')
    expect(card.textContent).toContain('niels@lab.example')
    // One address line per external, none for the two Operai people.
    expect(within(card).getAllByTestId('meetings-participant-email')).toHaveLength(2)
    expect((card.textContent ?? '').match(/@/g)).toHaveLength(2)
  })

  it('says when the answers were read and that invitees changed in Google are not added (AC-5.5)', async () => {
    serve(people())
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).getByTestId('meetings-answers-updated').textContent).toMatch(/^Answers updated /)
    expect(within(card).getByText(en.participants.googleInviteesNote)).not.toBeNull()
  })

  it('before the first sync the card says the answers are not read yet', async () => {
    const base = people()
    serve({ ...base, schedule: { ...base.schedule!, lastSyncedAt: null } })
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).getByTestId('meetings-answers-updated').textContent).toBe(en.participants.answersPending)
  })

  it('an unscheduled meeting shows no answers and no Google note, but an external email', async () => {
    serve(
      meeting({
        participants: [
          { id: 'p1', kind: 'operai', person: GRACE },
          { id: 'p2', kind: 'external', name: 'Marie Curie', organisation: null, email: 'marie@acme.example' },
        ],
      }),
    )
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).queryByTestId('meetings-participant-answer')).toBeNull()
    expect(within(card).queryByTestId('meetings-answers-updated')).toBeNull()
    expect(within(card).queryByText(en.participants.googleInviteesNote)).toBeNull()
    expect(card.textContent).toContain('marie@acme.example')
  })

  it('reads an absent answer or email (a server that predates scheduling) as none', async () => {
    serve(
      scheduledMeeting({
        participants: [
          { id: 'p1', kind: 'operai', person: GRACE },
          { id: 'p2', kind: 'external', name: 'Marie Curie', organisation: null },
        ],
      }),
    )
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).queryByTestId('meetings-participant-answer')).toBeNull()
    expect(within(card).queryByTestId('meetings-participant-email')).toBeNull()
  })

  it('Edit participants of a scheduled draft is a link to the schedule page, not the dialog', async () => {
    serve(scheduledMeeting())
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    const link = within(card).getByRole('link', { name: en.participants.card.edit })
    expect(link.getAttribute('href')).toBe('/meetings/m/m1/schedule')
    expect(within(card).queryByRole('button', { name: en.participants.card.edit })).toBeNull()
  })

  it('Edit participants of an unscheduled draft opens the dialog, which asks for an optional email', async () => {
    serve(meeting({ can: { ...CAN_CREATOR_DRAFT, manageParticipants: true } }), {
      'GET /authz/users/directory': () => ({ status: 200, body: { users: [] } }),
    })
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    await userEvent.click(within(card).getByRole('button', { name: en.participants.card.edit }))
    const dialog = await screen.findByRole('dialog', { name: en.participants.dialog.title })
    expect(within(dialog).getByLabelText(en.participants.email)).not.toBeNull()
  })

  it('no one is offered to edit anyone on a scheduled draft the caller cannot change', async () => {
    serve(scheduledMeeting({ role: 'participant', can: CAN_NONE }))
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).queryByRole('link', { name: en.participants.card.edit })).toBeNull()
    expect(within(card).queryByRole('button', { name: en.participants.card.edit })).toBeNull()
  })
})

describe('MeetingPage: Cancel meeting (F6, AC-4.3)', () => {
  const cancelRoute = (answer: () => { status: number; body?: unknown }): Routes => ({
    'POST /meetings/:id/cancel': () => answer(),
  })

  const openDialog = async () => {
    await userEvent.click(screen.getByRole('button', { name: t.cancel.action }))
    return screen.findByRole('alertdialog', { name: t.cancel.title })
  }

  it('confirming cancels, closes the dialog, switches to the read-only state, confirms and focuses the heading', async () => {
    let state: Meeting = scheduledMeeting()
    const api = serve(() => state, {
      ...cancelRoute(() => {
        state = cancelledMeeting()
        return { status: 200, body: state }
      }),
    })
    await loaded()
    const dialog = await openDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: t.cancel.action }))

    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls(api, 'POST', '/meetings/m1/cancel')).toHaveLength(1)
    expect(screen.getByText(t.cancel.saved)).not.toBeNull()
    expect(screen.getByTestId('meetings-cancelled-banner')).not.toBeNull()
    expect(screen.getByText(en.common.status.meeting.cancelled)).not.toBeNull()
    expect(screen.queryByRole('button', { name: t.cancel.action })).toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('Keep meeting closes without a request and returns focus to the Cancel meeting button', async () => {
    const api = serve(scheduledMeeting())
    await loaded()
    const opener = screen.getByRole('button', { name: t.cancel.action })
    const dialog = await openDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: t.cancel.keep }))

    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls(api, 'POST', '/meetings/m1/cancel')).toHaveLength(0)
    expect(document.activeElement).toBe(opener)
    expect(screen.queryByTestId('meetings-cancelled-banner')).toBeNull()
  })

  it('a Google failure keeps the dialog open with the sentence, the meeting unchanged (A3)', async () => {
    serve(scheduledMeeting(), cancelRoute(() => ({ status: 503, body: problem(503, 'calendar_unavailable') })))
    await loaded()
    const dialog = await openDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: t.cancel.action }))

    expect(await within(dialog).findByText(t.cancel.failed)).not.toBeNull()
    expect(screen.queryByTestId('meetings-cancelled-banner')).toBeNull()
    expect(screen.queryByText(t.cancel.saved)).toBeNull()
  })

  it('a meeting that was cancelled elsewhere shows the sentence in the dialog and reads the page again behind it', async () => {
    let state: Meeting = scheduledMeeting()
    const api = serve(() => state, {
      ...cancelRoute(() => {
        state = cancelledMeeting()
        return { status: 409, body: problem(409, 'already_cancelled') }
      }),
    })
    await loaded()
    const dialog = await openDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: t.cancel.action }))

    expect(await within(dialog).findByText(en.schedule.errors.codes.already_cancelled)).not.toBeNull()
    await vi.waitFor(() => expect(screen.getByTestId('meetings-cancelled-banner')).not.toBeNull())
    expect(calls(api, 'GET', '/meetings/m1').length).toBeGreaterThanOrEqual(2)
    // The button that opened the dialog is gone: closing it must not lose focus.
    await userEvent.click(within(dialog).getByRole('button', { name: t.cancel.keep }))
    await vi.waitFor(() => expect(document.activeElement).toBe(heading()))
  })
})

describe('MeetingPage: a cancelled meeting (F9, AC-4.7, AC-10.2)', () => {
  it('shows the banner and the Cancelled status, with no capture panel and no tabs', async () => {
    serve(cancelledMeeting({ source: 'recorded', summaryCount: 2 }))
    await loaded()

    expect(screen.getByTestId('meetings-cancelled-banner').textContent).toContain(t.cancelledBanner)
    expect(screen.getByText(en.common.status.meeting.cancelled)).not.toBeNull()
    expect(screen.getByText(t.scheduled)).not.toBeNull()
    for (const id of ['stub-consent', 'stub-recording', 'stub-upload', 'stub-text']) {
      expect(screen.queryByTestId(id)).toBeNull()
    }
    expect(screen.queryByTestId('meetings-content-tabs')).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByTestId('meetings-draft-empty')).toBeNull()
  })

  it('still shows the notes and the attachments, read-only, to the creator, a participant and a host reader (AC-4.7)', async () => {
    for (const role of ['creator', 'participant', 'host_reader'] as const) {
      serve(cancelledMeeting({ role, can: role === 'creator' ? { ...CAN_NONE, deleteMeeting: true } : CAN_NONE }))
      await loaded()
      expect(screen.getByTestId('stub-notes').dataset['readOnly']).toBe('true')
      expect(screen.getByTestId('stub-attachments').dataset['readOnly']).toBe('true')
      cleanup()
    }
  })

  it('leaves the notes and the attachments writable on a meeting that is not cancelled', async () => {
    serve(readyMeeting())
    await loaded()
    expect(screen.getByTestId('stub-notes').dataset['readOnly']).toBe('false')
    expect(screen.getByTestId('stub-attachments').dataset['readOnly']).toBe('false')
  })

  it('still shows details and participants, with the Calendar fact "Event cancelled"', async () => {
    serve(cancelledMeeting())
    await loaded()
    const details = screen.getByTestId('meetings-details-card')
    expect(details.textContent).toContain(t.details.eventCancelled)
    expect(details.textContent).toContain(formatDateTimeRange(PLANNED_START, PLANNED_END))
    expect(screen.getByTestId('meetings-participants-card')).not.toBeNull()
  })

  it('offers only Delete meeting to the creator', async () => {
    serve(cancelledMeeting())
    await loaded()
    expect(screen.getByRole('button', { name: t.actions.deleteMeeting })).not.toBeNull()
    expect(screen.queryByRole('button', { name: t.cancel.action })).toBeNull()
    expect(screen.queryByRole('button', { name: t.actions.editDetails })).toBeNull()
    expect(screen.queryByRole('link', { name: en.schedule.heading.edit })).toBeNull()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).queryByRole('button')).toBeNull()
    expect(within(card).queryByRole('link')).toBeNull()
  })

  it('offers nothing to someone who opened it as a participant', async () => {
    serve(cancelledMeeting({ role: 'participant', can: CAN_NONE }))
    await loaded()
    expect(screen.queryByRole('button', { name: t.actions.deleteMeeting })).toBeNull()
    expect(screen.getByTestId('meetings-cancelled-banner')).not.toBeNull()
  })

  it('is not polled like a processing meeting', async () => {
    const api = serve(cancelledMeeting())
    await loaded()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls(api, 'GET', '/meetings/m1')).toHaveLength(1)
  })
})

describe('MeetingPage: Delete meeting of a scheduled meeting (F7, AC-4.4)', () => {
  const future = '2099-01-01T10:00:00.000Z'

  it('says the calendar event is cancelled when the planned end is still ahead', async () => {
    serve(scheduledMeeting({ plannedEnd: future, schedule: { ...scheduledMeeting().schedule!, plannedEnd: future } }))
    await loaded()
    await userEvent.click(screen.getByRole('button', { name: t.actions.deleteMeeting }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain(t.delete.calendarLine)
  })

  it('does not mention the calendar once the meeting is cancelled', async () => {
    serve(cancelledMeeting({ plannedEnd: future }))
    await loaded()
    await userEvent.click(screen.getByRole('button', { name: t.actions.deleteMeeting }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).not.toContain(t.delete.calendarLine)
  })

  it('leaves for the list once deleted', async () => {
    serve(scheduledMeeting({ plannedEnd: future }), {
      'DELETE /meetings/:id': () => ({ status: 204 }),
    })
    const router = await loaded()
    await userEvent.click(screen.getByRole('button', { name: t.actions.deleteMeeting }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('checkbox'))
    await userEvent.click(within(dialog).getByRole('button', { name: en.erase.delete.confirm }))
    await vi.waitFor(() => expect(router.state.location.pathname).toMatch(/^\/?$/))
  })
})

describe('the schedule page: its stale banner (T47)', () => {
  it('reads schedule.stale, in place of the generic sentence, when the save is refused as stale', async () => {
    const current = scheduledMeeting()
    serve(current, {
      ...scheduleRoutes({ meeting: current }),
      'PATCH /meetings/:id/schedule': () => ({ status: 412, body: problem(412, 'stale') }),
    })
    const router = createAppRouter('/meetings', undefined, createMemoryHistory({ initialEntries: ['/meetings/m/m1/schedule'] }))
    render(<RouterProvider router={router} />)
    await screen.findByTestId('meetings-schedule-form')
    const title = (await screen.findByLabelText(new RegExp(`^${en.newMeeting.fields.title}`))) as HTMLInputElement
    await userEvent.clear(title)
    await userEvent.type(title, 'Typed title')
    await userEvent.click(screen.getByRole('button', { name: en.schedule.save.label }))

    const banner = await screen.findByTestId('meetings-stale-write')
    expect(banner.textContent).toContain(en.schedule.stale)
    expect(banner.textContent).not.toContain(en.common.staleWrite.body)
  })
})

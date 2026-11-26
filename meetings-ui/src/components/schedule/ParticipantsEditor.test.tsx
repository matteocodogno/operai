/**
 * @vitest-environment jsdom
 *
 * `ParticipantsEditor` (specs/20261126-meeting-scheduling T43; design.md F3, S1 §3, Accessibility; AC-2.1 to AC-2.4, AC-7.3):
 * the creator row without Remove, the three ways to add somebody, the "n of 30" limit with the creator not counted, a CRM contact
 * becoming a plain external row (D11), contacts only when the server returns them (A6), and the Remove focus rules.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
  registerNavigationBlocker: vi.fn(() => () => undefined),
}))

import { apiFetch } from 'shell/session'
import type { InviteeCandidates } from '../../lib/types'
import { en } from '../../strings'
import { fakeApi, inviteeCandidates, problem } from '../../test-support/fakeApi'
import { MAX_PARTICIPANTS, ParticipantsEditor } from './ParticipantsEditor'
import type { ParticipantRow, ParticipantsEditorProps } from './ParticipantsEditor'

const t = en.schedule.participants

const DIRECTORY = {
  users: [
    { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@welld.example', entity: null },
    { id: 'u-grace', name: 'Grace Hopper', email: 'grace@welld.example', entity: null },
    { id: 'u-linus', name: 'Linus Torvalds', email: 'linus@welld.example', entity: null },
  ],
}

beforeEach(() => {
  window.scrollTo = () => undefined
  vi.mocked(apiFetch).mockImplementation(
    fakeApi({ 'GET /authz/users/directory': () => ({ status: 200, body: DIRECTORY }) }) as unknown as typeof apiFetch,
  )
})

afterEach(() => {
  cleanup()
  vi.mocked(apiFetch).mockReset()
})

const answering = (answer: () => Promise<InviteeCandidates>) => () => answer()

const external = (n: number): ParticipantRow => ({
  key: `x${n}`,
  kind: 'external',
  name: `Guest ${n}`,
  email: `guest${n}@client.example`,
})

/** The editor with the rows held the way the page holds them. */
function Harness({
  initial = [],
  onRows,
  ...props
}: { initial?: ParticipantRow[]; onRows?: (rows: ParticipantRow[]) => void } & Partial<ParticipantsEditorProps>) {
  const [rows, setRows] = useState<ParticipantRow[]>(initial)
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <ParticipantsEditor
        rows={rows}
        onChange={(next) => {
          setRows(next)
          onRows?.(next)
        }}
        callerId="u-ada"
        loadCandidates={null}
        {...props}
      />
      <button type="submit">outer submit</button>
    </form>
  )
}

const colleaguePicker = () => screen.getByRole('combobox', { name: new RegExp(t.addColleague) })
const nameField = () => screen.getByLabelText(t.name) as HTMLInputElement
const emailField = () => screen.getByLabelText(t.email) as HTMLInputElement
const addButton = () => screen.getByRole('button', { name: t.add })
const list = () => screen.getByRole('list', { name: t.listLabel })

describe('the creator row (AC-2.1)', () => {
  it('is first, says You with an Organiser mark and has no Remove; it is not counted', () => {
    render(<Harness initial={[external(1)]} />)
    const rows = within(list()).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]!).getByText(t.you)).not.toBeNull()
    expect(within(rows[0]!).getByText(t.organiser)).not.toBeNull()
    expect(within(rows[0]!).queryByRole('button')).toBeNull()
    expect(screen.queryByRole('button', { name: t.remove(t.you) })).toBeNull()
    expect(screen.getByTestId('meetings-schedule-participants-count').textContent).toBe(t.count(1, 30))
  })

  it('counts nobody else as 0 of 30 and says nobody else is invited', () => {
    render(<Harness />)
    expect(screen.getByTestId('meetings-schedule-participants-count').textContent).toBe('0 of 30')
    expect(screen.getByText(t.empty)).not.toBeNull()
  })

  it('never offers the caller as a colleague', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(colleaguePicker())
    await user.type(colleaguePicker(), 'a')
    expect(await screen.findByRole('option', { name: /Grace Hopper/ })).not.toBeNull()
    expect(screen.queryByRole('option', { name: /Ada Lovelace/ })).toBeNull()
  })
})

describe('adding a colleague', () => {
  it('adds a row with the Colleague mark and no email, keeps focus in the picker and says who was added', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(<Harness onRows={(rows) => seen.push(rows)} />)
    await user.click(colleaguePicker())
    await user.type(colleaguePicker(), 'Gra')
    await user.click(await screen.findByRole('option', { name: /Grace Hopper/ }))

    expect(seen.at(-1)).toEqual([expect.objectContaining({ kind: 'user', userId: 'u-grace', name: 'Grace Hopper' })])
    const row = within(list()).getAllByRole('listitem')[1]!
    expect(within(row).getByText('Grace Hopper')).not.toBeNull()
    expect(within(row).getByText(t.colleague)).not.toBeNull()
    expect(row.textContent).not.toContain('grace@welld.example')
    expect(screen.getByTestId('meetings-schedule-participants-live').textContent).toBe(t.added('Grace Hopper'))
    expect((colleaguePicker() as HTMLInputElement).value).toBe('')
    // The same person is not offered twice.
    await user.type(colleaguePicker(), 'Gra')
    expect(screen.queryByRole('option', { name: /Grace Hopper/ })).toBeNull()
  })
})

describe('typed name and email (AC-2.4)', () => {
  it('adds an external row with name, email and the External mark, then clears the fields and keeps focus', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(<Harness onRows={(rows) => seen.push(rows)} />)
    await user.type(nameField(), '  Marie Curie ')
    await user.type(emailField(), ' marie@acme.example ')
    await user.click(addButton())

    expect(seen.at(-1)).toEqual([expect.objectContaining({ kind: 'external', name: 'Marie Curie', email: 'marie@acme.example' })])
    const row = within(list()).getAllByRole('listitem')[1]!
    expect(within(row).getByText('marie@acme.example')).not.toBeNull()
    expect(within(row).getByText(t.external)).not.toBeNull()
    expect(nameField().value).toBe('')
    expect(emailField().value).toBe('')
    expect(document.activeElement).toBe(nameField())
  })

  it('names an invalid email and adds nothing', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(<Harness onRows={(rows) => seen.push(rows)} />)
    await user.type(nameField(), 'Marie')
    await user.type(emailField(), 'marie@')
    await user.click(addButton())
    expect(seen).toHaveLength(0)
    expect(await screen.findByText(en.schedule.errors.email)).not.toBeNull()
    expect(emailField().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(emailField())
  })

  it('names an empty or over-long name, and an address already on the list', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[external(1)]} />)
    await user.type(emailField(), 'someone@client.example')
    await user.click(addButton())
    expect(await screen.findByText(en.schedule.errors.nameRequired)).not.toBeNull()

    await user.type(nameField(), 'x'.repeat(101))
    await user.click(addButton())
    expect(await screen.findByText(en.schedule.errors.nameTooLong)).not.toBeNull()

    await user.clear(nameField())
    await user.type(nameField(), 'Again')
    await user.clear(emailField())
    await user.type(emailField(), 'GUEST1@client.example')
    await user.click(addButton())
    expect(await screen.findByText(en.schedule.errors.alreadyAdded)).not.toBeNull()
    expect(within(list()).getAllByRole('listitem')).toHaveLength(2)
  })

  it('Enter in a typed field adds the person and never submits the form around it', async () => {
    const user = userEvent.setup()
    const submitted = vi.fn((event: Event) => event.preventDefault())
    const { container } = render(<Harness />)
    container.querySelector('form')!.addEventListener('submit', submitted)
    await user.type(nameField(), 'Marie')
    await user.type(emailField(), 'marie@acme.example{Enter}')
    expect(submitted).not.toHaveBeenCalled()
    expect(within(list()).getAllByRole('listitem')).toHaveLength(2)
  })
})

describe('contacts of the host company (AC-2.2, AC-2.3, A6, D11)', () => {
  it('offers the contacts with name and email, and a pick becomes a plain external row with the organisation', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(
      <Harness
        loadCandidates={answering(async () => inviteeCandidates({ contacts: [{ key: 'c1', name: 'Marie Curie', email: 'marie@acme.example' }] }))}
        onRows={(rows) => seen.push(rows)}
      />,
    )
    const picker = await screen.findByRole('combobox', { name: new RegExp(t.addContact('Acme')) })
    await user.click(picker)
    const option = await screen.findByRole('option', { name: /Marie Curie/ })
    expect(option.textContent).toContain('marie@acme.example')
    await user.click(option)

    expect(seen.at(-1)).toEqual([
      { key: expect.any(String), kind: 'external', name: 'Marie Curie', email: 'marie@acme.example', organisation: 'Acme' },
    ])
    // Nothing of the CRM is left on the row: no contact mark, no contact id.
    const row = within(list()).getAllByRole('listitem')[1]!
    expect(within(row).getByText(t.external)).not.toBeNull()
    expect(row.textContent).not.toMatch(/contact/i)
    expect(JSON.stringify(seen.at(-1))).not.toContain('c1')
    // And the same contact is not offered again while they are on the list.
    await user.click(screen.getByRole('combobox', { name: new RegExp(t.addContact('Acme')) }))
    expect(screen.queryByRole('option', { name: /Marie Curie/ })).toBeNull()
  })

  it('never offers a contact without an email address, and says so when none is left', async () => {
    const user = userEvent.setup()
    render(
      <Harness
        loadCandidates={answering(async () => ({
          state: 'ok',
          organisation: 'Acme',
          contacts: [{ key: 'c1', name: 'No Mail', email: '' } as never, { key: 'c2', name: 'Null Mail', email: null } as never],
        }))}
      />,
    )
    await user.click(await screen.findByRole('combobox', { name: new RegExp(t.addContact('Acme')) }))
    expect(await screen.findByText(t.noContactsWithEmail)).not.toBeNull()
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('offers no contact picker and says nothing for a host without a company (none)', async () => {
    const loaded = vi.fn(async () => ({ state: 'none' }) as InviteeCandidates)
    render(<Harness loadCandidates={loaded} />)
    await waitFor(() => expect(loaded).toHaveBeenCalled())
    await screen.findByRole('combobox', { name: new RegExp(t.addColleague) })
    expect(screen.queryByRole('combobox', { name: /contact/i })).toBeNull()
    expect(screen.queryByText(t.contactsFailed)).toBeNull()
    expect(screen.queryByText(t.contactsLoading)).toBeNull()
    expect(screen.queryByText(t.noContactsWithEmail)).toBeNull()
  })

  it('offers none, with no message, to somebody the server refuses (403) or a host that is not there (422)', async () => {
    for (const status of [403, 422]) {
      const rejected = async (): Promise<InviteeCandidates> => {
        const { ApiError } = await import('../../lib/api')
        throw new ApiError({ status, title: `Problem ${status}`, code: status === 422 ? 'host_entity_not_found' : 'forbidden' })
      }
      const { unmount } = render(<Harness loadCandidates={rejected} />)
      await waitFor(() => expect(screen.queryByText(t.contactsLoading)).toBeNull())
      expect(screen.queryByText(t.contactsFailed)).toBeNull()
      expect(screen.queryByRole('combobox', { name: /contact/i })).toBeNull()
      unmount()
    }
  })

  it('says the contacts cannot be loaded on a 503, keeps typing an email possible, and Retry asks again', async () => {
    const user = userEvent.setup()
    let calls = 0
    const loader = async (): Promise<InviteeCandidates> => {
      calls += 1
      if (calls === 1) {
        const { ApiError } = await import('../../lib/api')
        throw new ApiError({ status: 503, title: 'Problem 503', code: 'host_unavailable' })
      }
      return inviteeCandidates()
    }
    render(<Harness loadCandidates={loader} />)
    expect(await screen.findByText(t.contactsFailed)).not.toBeNull()
    await user.type(nameField(), 'Marie')
    await user.type(emailField(), 'marie@acme.example')
    await user.click(addButton())
    expect(within(list()).getAllByRole('listitem')).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: en.common.retry }))
    expect(await screen.findByRole('combobox', { name: new RegExp(t.addContact('Acme')) })).not.toBeNull()
    expect(screen.queryByText(t.contactsFailed)).toBeNull()
  })

  it('announces the loading of contacts', () => {
    render(<Harness loadCandidates={() => new Promise<InviteeCandidates>(() => undefined)} />)
    expect(screen.getByText(t.contactsLoading)).not.toBeNull()
  })
})

describe('the limit (AC-2.1, A2)', () => {
  const thirty = Array.from({ length: MAX_PARTICIPANTS }, (_, n) => external(n))

  it('at 29 the 30th add works and the 31st is aria-disabled with the limit text', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(<Harness initial={thirty.slice(0, 29)} onRows={(rows) => seen.push(rows)} />)
    expect(screen.getByTestId('meetings-schedule-participants-count').textContent).toBe('29 of 30')
    expect(screen.queryByText(t.limit)).toBeNull()
    expect(addButton().getAttribute('aria-disabled')).toBeNull()

    await user.type(nameField(), 'Thirtieth')
    await user.type(emailField(), 'thirtieth@client.example')
    await user.click(addButton())
    expect(screen.getByTestId('meetings-schedule-participants-count').textContent).toBe('30 of 30')
    expect(screen.getByText(t.limit)).not.toBeNull()
    expect(addButton().getAttribute('aria-disabled')).toBe('true')
    expect(addButton().getAttribute('aria-describedby')).toBe('meetings-schedule-participants-limit')
    // The adders left out of reach did not take focus with them.
    expect(document.activeElement).toBe(screen.getByTestId('meetings-schedule-participants-limit'))

    seen.length = 0
    await user.type(nameField(), 'Thirty-first')
    await user.type(emailField(), 'thirtyfirst@client.example')
    await user.click(addButton())
    expect(seen).toHaveLength(0)
    expect(within(list()).getAllByRole('listitem')).toHaveLength(31) // the creator and the 30
    expect((colleaguePicker() as HTMLInputElement).matches(':disabled')).toBe(true)
  })

  it('Enter at the limit adds nothing either', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(<Harness initial={thirty} onRows={(rows) => seen.push(rows)} />)
    await user.type(nameField(), 'Late')
    await user.type(emailField(), 'late@client.example{Enter}')
    expect(seen).toHaveLength(0)
  })

  it('removing one takes the limit away again', async () => {
    const user = userEvent.setup()
    render(<Harness initial={thirty} />)
    await user.click(screen.getByRole('button', { name: t.remove('Guest 3') }))
    expect(screen.queryByText(t.limit)).toBeNull()
    expect(addButton().getAttribute('aria-disabled')).toBeNull()
    expect((colleaguePicker() as HTMLInputElement).matches(':disabled')).toBe(false)
  })
})

describe('Remove and focus (design Accessibility)', () => {
  const three = [external(1), external(2), external(3)]

  it('names each Remove by the person and moves focus to the next Remove', async () => {
    const user = userEvent.setup()
    render(<Harness initial={three} />)
    await user.click(screen.getByRole('button', { name: t.remove('Guest 1') }))
    expect(within(list()).queryByText('Guest 1')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t.remove('Guest 2') }))
    expect(screen.getByTestId('meetings-schedule-participants-live').textContent).toBe(t.removed('Guest 1'))
  })

  it('removing a middle one also lands on the one that followed it', async () => {
    const user = userEvent.setup()
    render(<Harness initial={three} />)
    await user.click(screen.getByRole('button', { name: t.remove('Guest 2') }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t.remove('Guest 3') }))
  })

  it('removing the last one moves focus to the colleague picker', async () => {
    const user = userEvent.setup()
    render(<Harness initial={three} />)
    await user.click(screen.getByRole('button', { name: t.remove('Guest 3') }))
    expect(document.activeElement).toBe(colleaguePicker())
  })

  it('removing the last one with no directory access lands on the typed name instead of nowhere', async () => {
    const user = userEvent.setup()
    vi.mocked(apiFetch).mockImplementation(
      fakeApi({ 'GET /authz/users/directory': () => ({ status: 403, body: problem(403, 'forbidden') }) }) as unknown as typeof apiFetch,
    )
    render(<Harness initial={[external(1)]} />)
    await screen.findByText(en.participants.dialog.picker.unavailableHint)
    await user.click(screen.getByRole('button', { name: t.remove('Guest 1') }))
    expect(document.activeElement).toBe(nameField())
  })
})

describe('"Email needed" rows (AC-7.3)', () => {
  const needy: ParticipantRow = { key: 'n1', kind: 'external', name: 'Marie Curie', email: '' }

  it('shows an inline Email field for a row without one, and the typed value is held in the row', async () => {
    const user = userEvent.setup()
    const seen: ParticipantRow[][] = []
    render(<Harness initial={[needy]} onRows={(rows) => seen.push(rows)} />)
    const field = screen.getByLabelText(new RegExp(t.emailFor('Marie Curie'))) as HTMLInputElement
    expect(screen.getByText(t.emailNeeded)).not.toBeNull()
    await user.type(field, 'marie@acme.example')
    expect(seen.at(-1)).toEqual([expect.objectContaining({ key: 'n1', email: 'marie@acme.example' })])
    // Remove stays available, so the row can also be dropped.
    expect(screen.getByRole('button', { name: t.remove('Marie Curie') })).not.toBeNull()
  })

  it('shows the error the page gives the row on its own field, and Enter in it does not submit', async () => {
    const user = userEvent.setup()
    const submitted = vi.fn((event: Event) => event.preventDefault())
    const { container } = render(<Harness initial={[needy]} rowErrors={{ 0: en.schedule.errors.emailNeeded('Marie Curie') }} />)
    container.querySelector('form')!.addEventListener('submit', submitted)
    const field = screen.getByLabelText(new RegExp(t.emailFor('Marie Curie')))
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(en.schedule.errors.emailNeeded('Marie Curie'))).not.toBeNull()
    await user.type(field, 'x{Enter}')
    expect(submitted).not.toHaveBeenCalled()
  })

  it('shows a server error on a row that has an address, as an alert on the row', () => {
    render(<Harness initial={[external(1)]} rowErrors={{ 0: en.schedule.errors.email }} />)
    const row = within(list()).getAllByRole('listitem')[1]!
    expect(within(row).getByRole('alert').textContent).toBe(en.schedule.errors.email)
  })
})

describe('the whole list', () => {
  it('shows an error for the list as a whole', () => {
    render(<Harness listError={t.limit} />)
    expect(screen.getByTestId('meetings-schedule-participants-error').textContent).toBe(t.limit)
  })

  it('disables every way of changing it while the form is being sent', () => {
    render(<Harness initial={[external(1)]} disabled />)
    expect((screen.getByRole('button', { name: t.remove('Guest 1') }) as HTMLButtonElement).disabled).toBe(true)
    expect((colleaguePicker() as HTMLInputElement).matches(':disabled')).toBe(true)
    expect(nameField().matches(':disabled')).toBe(true)
  })
})

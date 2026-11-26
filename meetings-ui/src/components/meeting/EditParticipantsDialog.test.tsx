/**
 * @vitest-environment jsdom
 *
 * The optional email of an external participant in the Edit participants dialog (specs/20261126-meeting-scheduling
 * T46; design.md S7; AC-2.4, AC-2.5, AC-7.3). The rest of the dialog is covered by `Participants.test.tsx`.
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Meeting, Participant } from '../../lib/types'
import { en } from '../../strings'
import { GRACE, fakeApi, problem, readyMeeting } from '../../test-support/fakeApi'
import type { FakeHandler } from '../../test-support/fakeApi'
import EditParticipantsDialog from './EditParticipantsDialog'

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

const d = en.participants.dialog

const external = (id: string, name: string, email?: string | null): Participant => ({
  id,
  kind: 'external',
  name,
  organisation: null,
  ...(email !== undefined ? { email } : {}),
})

const serve = (extra: Record<string, FakeHandler> = {}) => {
  const api = fakeApi({ 'GET /authz/users/directory': () => ({ status: 200, body: { users: [] } }), ...extra })
  session.apiFetch.mockImplementation(api)
  return api
}

const open = (meeting: Meeting = readyMeeting()) => {
  const onClose = vi.fn()
  const onChanged = vi.fn()
  render(<EditParticipantsDialog meeting={meeting} onClose={onClose} onChanged={onChanged} />)
  return { onClose, onChanged }
}

const nameField = () => screen.getByLabelText(new RegExp(`^${d.name}`)) as HTMLInputElement
const emailField = () => screen.getByLabelText(new RegExp(`^${en.participants.email}`)) as HTMLInputElement
const add = () => userEvent.click(screen.getByRole('button', { name: d.add }))
const list = () => screen.getByRole('list', { name: d.listLabel })

const putBody = (api: ReturnType<typeof fakeApi>) => {
  const call = api.mock.calls.find(
    ([url, init]) => new URL(String(url)).pathname === '/meetings/m1/participants' && init?.method === 'PUT',
  )
  return JSON.parse(String(call![1]?.body)) as unknown
}

describe('EditParticipantsDialog: the optional email of an external person (S7)', () => {
  it('has an Email field next to the name and the organisation, and it is not required', async () => {
    serve()
    open()
    expect(emailField().type).toBe('email')
    expect(emailField().required).toBe(false)
    await userEvent.type(nameField(), 'Zed Client')
    await add()
    expect(within(list()).getByText('Zed Client')).not.toBeNull()
    expect(screen.queryByText(en.schedule.errors.email)).toBeNull()
  })

  it('accepts a valid address, shows it on the row and clears the field', async () => {
    serve()
    open()
    await userEvent.type(nameField(), 'Zed Client')
    await userEvent.type(emailField(), '  zed@client.example ')
    await add()

    expect(within(list()).getByText('zed@client.example')).not.toBeNull()
    expect(emailField().value).toBe('')
  })

  it('names an invalid address on the field, adds nobody and puts focus on the field', async () => {
    serve()
    open()
    await userEvent.type(nameField(), 'Zed Client')
    await userEvent.type(emailField(), 'not-an-email')
    await add()

    expect(await screen.findByText(en.schedule.errors.email)).not.toBeNull()
    expect(emailField().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(emailField())
    expect(screen.queryByRole('list', { name: d.listLabel })).toBeNull()
    // What was typed stays.
    expect(nameField().value).toBe('Zed Client')
    expect(emailField().value).toBe('not-an-email')
  })

  it.each(['a@b', 'a b@c.example', '@c.example', 'a@@c.example', `${'x'.repeat(250)}@c.example`])(
    'refuses %s',
    async (address) => {
      serve()
      open()
      await userEvent.type(nameField(), 'Zed')
      await userEvent.click(emailField())
      await userEvent.paste(address)
      await add()
      expect(await screen.findByText(en.schedule.errors.email)).not.toBeNull()
    },
  )

  it('a name error is shown with an email error, and focus goes to the name first', async () => {
    serve()
    open()
    await userEvent.type(emailField(), 'bad')
    await add()
    expect(await screen.findByText(d.errors.nameRequired)).not.toBeNull()
    expect(screen.getByText(en.schedule.errors.email)).not.toBeNull()
    expect(document.activeElement).toBe(nameField())
  })

  it('Enter in the email field adds the person', async () => {
    serve()
    open()
    await userEvent.type(nameField(), 'Zed Client')
    await userEvent.type(emailField(), 'zed@client.example{Enter}')
    expect(within(list()).getByText('Zed Client')).not.toBeNull()
  })

  it('shows the address of a person already on the meeting, and nothing for one without', () => {
    serve()
    open(readyMeeting({ participants: [external('p1', 'Ann', 'ann@x.example'), external('p2', 'Bob'), external('p3', 'Cy', null)] }))
    const rows = within(list()).getAllByRole('listitem')
    expect(rows[0]!.textContent).toContain('ann@x.example')
    expect(rows[1]!.textContent).not.toContain('@')
    expect(rows[2]!.textContent).not.toContain('@')
  })

  it('sends the address of a new person, and keeps the address of everyone it does not touch', async () => {
    const api = serve({ 'PUT /meetings/:id/participants': () => ({ status: 200, body: readyMeeting() }) })
    const { onClose } = open(
      readyMeeting({
        participants: [{ id: 'p0', kind: 'operai', person: GRACE }, external('p1', 'Ann', 'ann@x.example'), external('p2', 'Bob')],
      }),
    )
    await userEvent.type(nameField(), 'Zed Client')
    await userEvent.type(emailField(), 'zed@client.example')
    await add()
    await userEvent.click(screen.getByRole('button', { name: d.save }))

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(putBody(api)).toEqual({
      participants: [
        { userId: 'u-grace' },
        { name: 'Ann', email: 'ann@x.example' },
        { name: 'Bob' },
        { name: 'Zed Client', email: 'zed@client.example' },
      ],
    })
  })

  it('an unchanged list, addresses included, closes without a request', async () => {
    const api = serve()
    const { onClose } = open(readyMeeting({ participants: [external('p1', 'Ann', 'ann@x.example')] }))
    await userEvent.click(screen.getByRole('button', { name: d.save }))
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
  })

  it('a refusal by the server that names an address (422) is shown on that row and keeps the dialog and the list', async () => {
    serve({
      'PUT /meetings/:id/participants': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants[1].email', code: 'invalid' }] }),
      }),
    })
    const { onClose, onChanged } = open(readyMeeting({ participants: [external('p1', 'Ann'), external('p2', 'Bob')] }))
    await userEvent.type(nameField(), 'Zed')
    await userEvent.type(emailField(), 'zed@client.example')
    await add()
    await userEvent.click(screen.getByRole('button', { name: d.save }))

    const rows = await vi.waitFor(() => {
      const items = within(list()).getAllByRole('listitem')
      expect(within(items[1]!).getByRole('alert').textContent).toBe(en.schedule.errors.email)
      return items
    })
    expect(rows).toHaveLength(3)
    expect(onClose).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('an address the server finds twice (duplicate) reads as already added, on the later row', async () => {
    serve({
      'PUT /meetings/:id/participants': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants[1].email', code: 'duplicate' }] }),
      }),
    })
    open(readyMeeting({ participants: [external('p1', 'Ann', 'a@x.example')] }))
    await userEvent.type(nameField(), 'Bob')
    await userEvent.type(emailField(), 'A@x.example')
    await add()
    await userEvent.click(screen.getByRole('button', { name: d.save }))

    await vi.waitFor(() => {
      const items = within(list()).getAllByRole('listitem')
      expect(within(items[1]!).getByRole('alert').textContent).toBe(en.schedule.errors.alreadyAdded)
      expect(within(items[0]!).queryByRole('alert')).toBeNull()
    })
  })

  it('any other failure keeps the old behaviour: one message in the dialog', async () => {
    serve({ 'PUT /meetings/:id/participants': () => ({ status: 500, body: problem(500) }) })
    const { onClose } = open(readyMeeting({ participants: [external('p1', 'Ann')] }))
    await userEvent.click(screen.getByRole('button', { name: d.remove('Ann') }))
    await userEvent.click(screen.getByRole('button', { name: d.save }))
    expect(await screen.findByRole('alert')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

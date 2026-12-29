/**
 * @vitest-environment jsdom
 *
 * GuestContactField (specs/20261221-service-desk-portal R-G14, design W1): Enter and Escape in the CRM contact field, inside
 * a real `FormDialog` holding a valid address, so that a submit is possible and a missing guard shows. The keys go through
 * user-event, which submits a form on Enter as a browser does (`fireEvent` does not).
 */
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FormDialog } from '@operai/ui'
import { fakeApi, problem } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
}))

import GuestContactField from './GuestContactField'

const LIST = 'GET /projects/p1/desk/contacts'

const submit = vi.fn()
const close = vi.fn()
const fill = vi.fn()

function Dialog() {
  const [email, setEmail] = useState('valid@client.test')
  const [reading, setReading] = useState(false)
  return (
    <FormDialog
      title="Dialog"
      submitLabel="Add"
      busyLabel="Adding"
      cancelLabel="Cancel"
      closeLabel="Close"
      busy={false}
      canSubmit={email !== ''}
      error={null}
      onSubmit={submit}
      onCancel={close}
    >
      <GuestContactField
        projectId="p1"
        reading={reading}
        onReadingChange={setReading}
        onFill={fill}
        onRefused={() => false}
        onReplaced={() => undefined}
      />
      <input aria-label="Email" value={email} onChange={(event) => setEmail(event.target.value)} />
    </FormDialog>
  )
}

const install = (extra: Record<string, FakeHandler> = {}) =>
  apiFetch.mockImplementation(
    fakeApi({
      [LIST]: () => ({
        status: 200,
        body: { items: [{ id: 'k1', name: 'Jane Roe', jobTitle: 'CTO' }], truncated: false },
      }),
      'GET /projects/p1/desk/contacts/k1': () => ({ status: 200, body: { name: 'Jane Roe', email: null } }),
      ...extra,
    }),
  )

const field = () => screen.getByLabelText('CRM contact') as HTMLInputElement
const ready = async () => {
  render(<Dialog />)
  await waitFor(() => expect(field().getAttribute('aria-disabled')).toBeNull())
  expect(document.activeElement).toBe(field())
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AC-2.10: what choosing a contact says to a screen reader', () => {
  /** The live region that holds `words`, or null. */
  const announced = (words: string) => screen.queryByText(words)?.closest('[aria-live]') ?? null

  it.each([
    ['has no address', null, 'The CRM holds no address for this contact.'],
    ['has one', 'jane@client.test', 'Address and name filled from Jane Roe.'],
  ])('says so when the contact %s', async (_case, email, words) => {
    const user = userEvent.setup()
    install({ 'GET /projects/p1/desk/contacts/k1': () => ({ status: 200, body: { name: 'Jane Roe', email } }) })
    await ready()
    expect(announced(words)).toBeNull()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(announced(words)).not.toBeNull())
  })
})

describe('R-G14: Enter in the contact field never submits the dialog', () => {
  it('the harness can submit: Enter in the address field does', async () => {
    const user = userEvent.setup()
    install()
    await ready()
    await user.click(screen.getByLabelText('Email'))
    await user.keyboard('{Enter}')
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('with an option highlighted it chooses it', async () => {
    const user = userEvent.setup()
    install()
    await ready()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(fill).toHaveBeenCalledWith({ name: 'Jane Roe', email: null }))
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(submit).not.toHaveBeenCalled()
  })

  it.each([
    ['text typed and nothing highlighted', 'jane'],
    ['no contact matching', 'zzz'],
  ])('with %s it does nothing and the list stays', async (_case, text) => {
    const user = userEvent.setup()
    install()
    await ready()
    await user.keyboard(`${text}{Enter}`)
    expect(screen.getByRole('listbox')).not.toBeNull()
    expect(submit).not.toHaveBeenCalled()
    expect(fill).not.toHaveBeenCalled()
  })

  it('with the list closed it does nothing, also just after a choice', async () => {
    const user = userEvent.setup()
    install()
    await ready()
    await user.keyboard('{Enter}')
    await user.keyboard('{ArrowDown}{Enter}{Enter}')
    expect(submit).not.toHaveBeenCalled()
  })

  it('while the contacts load it does nothing', async () => {
    const user = userEvent.setup()
    install({ [LIST]: () => new Promise(() => undefined) })
    render(<Dialog />)
    expect(document.activeElement).toBe(field())
    await user.keyboard('{Enter}')
    expect(submit).not.toHaveBeenCalled()
  })

  it('leaves Enter to Try again, which is a button and not the field', async () => {
    const user = userEvent.setup()
    let attempts = 0
    install({
      [LIST]: () =>
        attempts++ === 0 ? problem(503, 'crm_unavailable') : { status: 200, body: { items: [], truncated: false } },
    })
    render(<Dialog />)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    retry.focus()
    await user.keyboard('{Enter}')
    await screen.findByText('The CRM has no contacts for this client.')
    expect(attempts).toBe(2)
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('R-G14: Escape in the contact field', () => {
  it('closes the list only, keeping the text; a second one closes the dialog', async () => {
    const user = userEvent.setup()
    install()
    await ready()
    await user.keyboard('ja{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field().value).toBe('ja')
    expect(close).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('closes the dialog while the field is loading', async () => {
    const user = userEvent.setup()
    install({ [LIST]: () => new Promise(() => undefined) })
    render(<Dialog />)
    await user.keyboard('{Escape}')
    expect(close).toHaveBeenCalledTimes(1)
  })
})

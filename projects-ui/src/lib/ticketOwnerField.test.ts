import { describe, expect, it } from 'vitest'
import type { ResourceState } from '../hooks/useResource'
import { strings } from '../strings'
import type { DeskEntry, DeskView } from './deskApi'
import { ticketOwnerField } from './ticketOwnerField'

const t = strings.tasks.ticket.form
const ANNA: DeskEntry = { guestId: 'g1', email: 'a@client.test', name: 'Anna', addedAt: '2026-12-02T10:00:00.000Z' }
const annaLabel = t.entry(ANNA.name, ANNA.email)

const ready = (over: Partial<DeskView> | null): ResourceState<DeskView | null> =>
  ({
    status: 'ready',
    data:
      over === null
        ? null
        : {
            id: 'd1',
            projectId: 'p1',
            active: true,
            activatedAt: '2026-12-01T09:00:00.000Z',
            deactivatedAt: null,
            defaultAssignee: { id: 'u-ada', name: 'Ada', onProject: true },
            guests: [ANNA],
            version: 1,
            may: { manage: true },
            ...over,
          },
  }) as ResourceState<DeskView | null>
const reading = (status: 'loading' | 'error') => ({ status, data: null }) as ResourceState<DeskView | null>

describe('ticketOwnerField: what "Ticket for" can offer (AC-6.5, AC-6.6)', () => {
  it.each([
    ['nothing was read (an edit)', undefined, 'absent', null],
    ['the desk is being read', reading('loading'), 'loading', t.loading],
    ['the desk could not be read', reading('error'), 'failed', null],
    ['the project has no desk', ready(null), 'absent', null],
    ['the desk is deactivated', ready({ active: false }), 'inactive', t.inactive],
    ['the list is empty', ready({ guests: [] }), 'empty', t.empty],
    ['there are guests', ready({}), 'ready', null],
  ] as const)('%s', (_when, desk, state, reason) => {
    expect(ticketOwnerField(desk, null, null)).toMatchObject({ state, reason, gone: false })
  })

  it('offers the current guests, and nobody of a deactivated desk', () => {
    expect(ticketOwnerField(ready({}), null, null).options).toEqual([{ id: 'g1', label: annaLabel }])
    expect(ticketOwnerField(ready({ active: false }), null, null).options).toEqual([])
  })

  it('a chosen guest who left the list stays as the choice, marked, so the person decides again', () => {
    const chosen = { id: 'g1', label: annaLabel }
    expect(ticketOwnerField(ready({}), chosen, null).gone).toBe(false)
    expect(ticketOwnerField(ready({ guests: [] }), chosen, null)).toMatchObject({
      gone: true,
      options: [{ id: 'g1', label: t.gone(annaLabel) }],
    })
  })

  it('a chosen guest the server refused is marked even while the list still names them', () => {
    const field = ticketOwnerField(ready({}), { id: 'g1', label: annaLabel }, 'g1')
    expect(field).toMatchObject({ gone: true, options: [{ id: 'g1', label: t.gone(annaLabel) }] })
  })
})

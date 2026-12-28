/**
 * The state of "Ticket for" in the task form (specs/20261221-service-desk AC-6.5, AC-6.6, design S10), worked out of the
 * page's one desk read and the guest chosen so far. Pure: `TaskFormDialog` draws it.
 */
import type { ResourceState } from '../hooks/useResource'
import { strings } from '../strings'
import type { DeskView } from './deskApi'

/** The guest chosen, with the label they were chosen under, so they can still be named once they have left the list. */
export type TicketOwnerChoice = { id: string; label: string }

export type TicketOwnerField = {
  /** `absent`: nothing to offer (an edit, a project without a desk, a page that read none). */
  state: 'absent' | 'loading' | 'failed' | 'inactive' | 'empty' | 'ready'
  /** The chosen guest is not on the list as it stands now, or the server refused them: the person decides again. */
  gone: boolean
  options: TicketOwnerChoice[]
  /** Why nothing can be chosen, in place of the field's hint; null when something can. */
  reason: string | null
}

function stateOf(desk: ResourceState<DeskView | null> | undefined): TicketOwnerField['state'] {
  if (desk === undefined) return 'absent'
  if (desk.status === 'loading') return 'loading'
  if (desk.status === 'error') return 'failed'
  if (desk.data === null) return 'absent'
  if (!desk.data.active) return 'inactive'
  return desk.data.guests.length === 0 ? 'empty' : 'ready'
}

/** `desk` is undefined where the field is never offered (an edit); `goneId` is a guest the server refused (422 `guest_not_on_desk`). */
export function ticketOwnerField(
  desk: ResourceState<DeskView | null> | undefined,
  chosen: TicketOwnerChoice | null,
  goneId: string | null,
): TicketOwnerField {
  const t = strings.tasks.ticket.form
  const state = stateOf(desk)
  const entries = desk?.data?.active ? desk.data.guests : []
  const listed = chosen !== null && entries.some((entry) => entry.guestId === chosen.id)
  const gone = chosen !== null && (goneId === chosen.id || !listed)
  const options = entries.map((entry) => {
    const label = t.entry(entry.name, entry.email)
    return { id: entry.guestId, label: gone && chosen.id === entry.guestId ? t.gone(label) : label }
  })
  if (chosen !== null && !listed) options.push({ id: chosen.id, label: t.gone(chosen.label) })
  const reasons: Partial<Record<TicketOwnerField['state'], string>> = {
    loading: t.loading,
    inactive: t.inactive,
    empty: t.empty,
  }
  return { state, gone, options, reason: reasons[state] ?? null }
}

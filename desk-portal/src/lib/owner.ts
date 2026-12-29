/** Who opened a ticket, as the page may say it (design § S4). */
import type { Owner } from './types'

export type OwnerLabel = { kind: 'you' } | { kind: 'name'; name: string } | { kind: 'former' } | { kind: 'unknown' }

export function ownerLabel(owner: Owner, myEmail: string): OwnerLabel {
  if (owner.kind !== 'guest') return { kind: owner.kind }
  if (owner.email.toLowerCase() === myEmail.toLowerCase()) return { kind: 'you' }
  return { kind: 'name', name: owner.name ?? owner.email }
}

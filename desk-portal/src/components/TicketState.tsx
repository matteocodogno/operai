import { StatusBadge, type StatusMeaning } from '@operai/ui'
import { useStrings } from '../lib/localeContext'
import type { TicketState as State } from '../lib/types'

/** The same meaning, and so the same icon, as a task has in Projects. */
const MEANING: Record<State, StatusMeaning> = { open: 'pending', in_progress: 'progress', done: 'settled' }

export function TicketState({ state }: { state: State }) {
  const t = useStrings().tickets
  return <StatusBadge status={MEANING[state]}>{t.state[state]}</StatusBadge>
}

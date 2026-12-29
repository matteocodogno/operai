import { useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { StartingView } from '../components/StartingView'
import { useSession } from '../lib/session'
import { NoAccessPage } from './NoAccessPage'

/** `/`: on to the first desk by name, which is how projects-api lists them. */
export function HomePage() {
  const { state } = useSession()
  const navigate = useNavigate()
  const first = state.status === 'signed_in' ? state.me.desks[0]?.id : undefined

  useEffect(() => {
    if (first) void navigate({ to: '/d/$deskId', params: { deskId: first }, replace: true })
  }, [first, navigate])

  // projects-api answers `no_desk` rather than an empty list; an empty one means the same.
  if (state.status === 'signed_in' && !first) return <NoAccessPage />
  return <StartingView />
}

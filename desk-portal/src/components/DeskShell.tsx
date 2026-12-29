import { StatePanel, ToolLayout, buttonClassName } from '@operai/ui'
import { Link } from '@tanstack/react-router'
import { useEffect, type ReactNode, type RefObject } from 'react'
import { useStrings } from '../lib/localeContext'
import { useSession } from '../lib/session'
import { useClaimTitle } from '../lib/title'
import type { PortalDesk } from '../lib/types'
import { Screen } from './Screen'

/**
 * One desk, under its name, around each of its pages. A desk that is not the guest's shows nothing of them, and
 * nothing is asked about it.
 */
export function DeskShell({
  deskId,
  again,
  titleRef,
  children,
}: {
  deskId: string
  /** What on the same page asks for `/me` once more when it changes: the tab of the list. */
  again?: string
  titleRef?: RefObject<HTMLHeadingElement | null>
  children: (desk: PortalDesk) => ReactNode
}) {
  const { state, read } = useSession()
  const desk = state.status === 'signed_in' ? state.me.desks.find((desk) => desk.id === deskId) : undefined
  const t = useStrings()
  // This desk's title, only while its page is shown (US-10); the default where the guest has no such desk.
  useClaimTitle(desk?.title || null)

  // Each entry to a desk's page reads `/me` again, so that the desks and what they take are not left from sign-in.
  useEffect(() => {
    void read()
  }, [deskId, again, read])

  if (!desk) {
    return (
      <Screen>
        <StatePanel
          title={t.desks.unavailable}
          headingLevel={1}
          focusOnMount
          action={
            <Link to="/" className={buttonClassName({ variant: 'secondary' })}>
              {t.states.goToDesks}
            </Link>
          }
        />
      </Screen>
    )
  }

  // A desk's name is free text: one long word must wrap, not widen the page.
  return (
    <ToolLayout
      width="narrow"
      title={<span className="wrap-anywhere">{desk.name}</span>}
      titleRef={titleRef}
      focusableTitle
    >
      {children(desk)}
    </ToolLayout>
  )
}

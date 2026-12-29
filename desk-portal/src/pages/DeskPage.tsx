import { Banner, PageHeader, TabNav, buttonClassName, tabLinkClassName } from '@operai/ui'
import { Link, useParams, useSearch } from '@tanstack/react-router'
import { useRef } from 'react'
import { DeskShell } from '../components/DeskShell'
import { TicketList } from '../components/TicketList'
import { useStrings } from '../lib/localeContext'
import { useScreenFocus, useTabTitle } from '../lib/screens'
import { useSession } from '../lib/session'
import type { TicketTab } from '../lib/tickets'

/** Each tab is current for its own search alone: without `exact`, Not done would be current on Done too. */
const TAB_MATCH = { exact: true } as const

/** `/d/$deskId`: a desk's tickets, not done or done (design § S4). */
export function DeskPage() {
  const { deskId } = useParams({ from: '/guest/d/$deskId' })
  const { state: listed } = useSearch({ from: '/guest/d/$deskId' })
  const tab: TicketTab = listed === 'done' ? 'done' : 'open'
  const session = useSession().state
  const email = session.status === 'signed_in' ? session.me.email : ''
  const heading = useRef<HTMLHeadingElement>(null)
  const t = useStrings()
  useScreenFocus(`desk:${deskId}`, heading)
  useTabTitle(t.desks.tabTitle)

  return (
    <DeskShell deskId={deskId} again={tab} titleRef={heading}>
      {(desk) => (
        <>
          <PageHeader
            title={t.tickets.heading}
            actions={
              desk.acceptsTickets && (
                <Link
                  to="/d/$deskId/new"
                  params={{ deskId }}
                  className={buttonClassName({ variant: 'primary', className: 'max-[30rem]:w-full' })}
                >
                  {t.tickets.newTicket}
                </Link>
              )
            }
          />
          {!desk.acceptsTickets && <Banner tone="info">{t.tickets.closedDesk}</Banner>}
          <TabNav label={t.tickets.heading} wrap>
            <Link
              to="/d/$deskId"
              params={{ deskId }}
              search={{ state: undefined }}
              activeOptions={TAB_MATCH}
              className={tabLinkClassName}
            >
              {t.tickets.notDone}
            </Link>
            <Link
              to="/d/$deskId"
              params={{ deskId }}
              search={{ state: 'done' }}
              activeOptions={TAB_MATCH}
              className={tabLinkClassName}
            >
              {t.tickets.done}
            </Link>
          </TabNav>
          <TicketList key={`${deskId}/${tab}`} deskId={deskId} tab={tab} email={email} />
        </>
      )}
    </DeskShell>
  )
}

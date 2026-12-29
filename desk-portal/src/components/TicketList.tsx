/** One tab of a desk's tickets (design § S4). It is keyed by desk and tab. */
import {
  Banner,
  ListRows,
  LoadMore,
  SkeletonRows,
  StatePanel,
  VisuallyHidden,
  formatDate,
  listRowClassName,
  listRowMetaClassName,
} from '@operai/ui'
import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStrings } from '../lib/localeContext'
import { ownerLabel } from '../lib/owner'
import { useSession } from '../lib/session'
import { readTicketPage, ticketsCannotShow, ticketsPath, type TicketTab } from '../lib/tickets'
import type { PortalTicketSummary, TicketPage } from '../lib/types'
import { useRead } from '../lib/useRead'
import { TicketState } from './TicketState'

export function TicketList({ deskId, tab, email }: { deskId: string; tab: TicketTab; email: string }) {
  const { request } = useSession()
  const t = useStrings()
  const load = useCallback(
    async (signal: AbortSignal) => readTicketPage(await request(ticketsPath(deskId, tab), { signal })),
    [request, deskId, tab],
  )
  const { read, retry } = useRead(load)

  if (read.status === 'loading') {
    return (
      <>
        <VisuallyHidden live role="status">
          {t.tickets.loading}
        </VisuallyHidden>
        <SkeletonRows actions={0} />
      </>
    )
  }
  if (read.status === 'error') {
    return (
      <Banner tone="warning" retryLabel={t.states.retry} onRetry={retry}>
        {ticketsCannotShow(read.error) ? t.tickets.cannotShow : t.states.loadFailed}
      </Banner>
    )
  }
  return <Pages first={read.data} deskId={deskId} tab={tab} email={email} />
}

function Pages({ first, deskId, tab, email }: { first: TicketPage; deskId: string; tab: TicketTab; email: string }) {
  const { request } = useSession()
  const t = useStrings()
  const [page, setPage] = useState(first)
  const [more, setMore] = useState<{ loading: boolean; error: unknown; added: number | null }>({
    loading: false,
    error: null,
    added: null,
  })
  const list = useRef<HTMLDivElement>(null)
  /** The row to focus once the button that brought it is gone. */
  const focusRow = useRef<number | null>(null)

  useEffect(() => {
    if (focusRow.current === null) return
    list.current?.querySelectorAll('a')[focusRow.current]?.focus()
    focusRow.current = null
  }, [page])

  const loadMore = async () => {
    if (page.nextCursor === null) return
    setMore({ loading: true, error: null, added: null })
    try {
      const next = readTicketPage(await request(ticketsPath(deskId, tab, page.nextCursor)))
      const held = new Set(page.items.map((item) => item.id))
      const added = next.items.filter((item) => !held.has(item.id))
      if (next.nextCursor === null && added.length > 0) focusRow.current = page.items.length
      setPage({ items: [...page.items, ...added], nextCursor: next.nextCursor })
      setMore({ loading: false, error: null, added: added.length })
    } catch (error) {
      setMore({ loading: false, error, added: null })
    }
  }

  // Empty only when the server says there is nothing, and nothing more.
  if (page.items.length === 0 && page.nextCursor === null) {
    return tab === 'done' ? (
      <StatePanel title={t.tickets.emptyDoneTitle} />
    ) : (
      <StatePanel title={t.tickets.emptyOpenTitle}>{t.tickets.emptyOpenBody}</StatePanel>
    )
  }
  return (
    <div ref={list} className="flex flex-col gap-3">
      <ListRows label={tab === 'done' ? t.tickets.done : t.tickets.notDone}>
        {page.items.map((item) => (
          <Row key={item.id} item={item} deskId={deskId} tab={tab} email={email} />
        ))}
      </ListRows>
      <LoadMore
        hasMore={page.nextCursor !== null}
        loading={more.loading}
        onLoadMore={() => void loadMore()}
        label={t.tickets.loadMore}
        loadingLabel={t.tickets.loadingMore}
        announcement={more.added === null ? '' : t.tickets.loadedMore(more.added)}
        error={more.error === null ? null : ticketsCannotShow(more.error) ? t.tickets.cannotShow : t.states.loadFailed}
      />
    </div>
  )
}

function Row({
  item,
  deskId,
  tab,
  email,
}: {
  item: PortalTicketSummary
  deskId: string
  tab: TicketTab
  email: string
}) {
  const t = useStrings().tickets
  const date = formatDate(item.openedAt)
  const label = ownerLabel(item.owner, email)
  const opened =
    label.kind === 'name'
      ? t.openedBy(date, label.name)
      : label.kind === 'you'
        ? t.openedByYou(date)
        : label.kind === 'former'
          ? t.openedByFormer(date)
          : t.openedByUnknown(date)
  return (
    <Link
      to="/d/$deskId/t/$ticketId"
      params={{ deskId, ticketId: item.id }}
      search={tab === 'done' ? { state: 'done' } : {}}
      className={`${listRowClassName} flex-wrap`}
    >
      {/* Titles, names and addresses are free text: they wrap rather than widen the page. */}
      <span className="flex min-w-0 flex-col gap-1 wrap-anywhere">
        <span>{item.title}</span>
        <span className={listRowMetaClassName}>{opened}</span>
      </span>
      <TicketState state={item.state} />
    </Link>
  )
}

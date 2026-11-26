import type { CSSProperties } from 'react'
import { Badge, Icon, StatusBadge } from '@operai/ui'
import { describeHost, suiteLinkProps } from '../../lib/hostLinks'
import type { CalendarEvent as CalendarEventData, HostInfo } from '../../lib/types'
import { strings } from '../../strings'

export interface CalendarEventProps {
  event: CalendarEventData
  /** The time text ("10:00–11:00", or "All day"), formatted by the grid. */
  time: string
  /** The host registry's labels for the "Deal · <title>" line; `null` until (or unless) it is known. */
  hosts: HostInfo[] | null
  /** Where the event sits in the grid (set by `CalendarGrid`; ignored in the stacked layout). */
  style?: CSSProperties
}

/**
 * One event of the viewer's own calendar (design S6, AC-8.2, AC-8.3, AC-8.7). Time and title as in Google, wrapped,
 * never clipped. An ordinary Google event is plain text and not focusable. An Operai meeting the viewer can open
 * (`event.operai`) carries the "Operai meeting" mark, a left accent border, the title as a link to the meeting and
 * the host line as a second link (plain text while the host is closed or unavailable). A declined event says
 * "Declined" in a status badge, so neither colour nor strikethrough carries it.
 */
export default function CalendarEvent({ event, time, hosts, style }: CalendarEventProps) {
  const title = event.title.trim() === '' ? strings.calendar.untitled : event.title
  const operai = event.operai
  const host = operai?.host ? describeHost(operai.host, hosts) : null
  return (
    <li
      data-testid="calendar-event"
      data-event-id={event.id}
      data-operai={operai ? 'true' : undefined}
      style={style}
      className={[
        'relative z-10 min-w-0 break-words rounded-sm border border-rule bg-ink-soft p-2 text-sm text-text',
        operai ? 'border-l-4 border-l-acc' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <p className="font-mono text-xs text-soft">{time}</p>
      <p className="font-medium">
        {operai ? (
          <a className="link" {...suiteLinkProps(`/my-meetings/m/${encodeURIComponent(operai.meetingId)}`)}>
            {title}
          </a>
        ) : (
          title
        )}
      </p>
      {(operai || event.declined) && (
        <p className="mt-1 flex flex-wrap items-center gap-1">
          {operai && (
            <Badge tone="accent" glyph={<Icon name="calendar" />}>
              {strings.calendar.operaiMeeting}
            </Badge>
          )}
          {event.declined && <StatusBadge status="failed">{strings.calendar.event.declined}</StatusBadge>}
        </p>
      )}
      {host && host.kind !== 'missing' && (
        <p className="mt-1 text-xs">
          {host.kind === 'open' ? (
            <a className="link" {...suiteLinkProps(host.href)}>
              {host.text}
            </a>
          ) : (
            <span className="text-soft">{host.text}</span>
          )}
        </p>
      )}
    </li>
  )
}

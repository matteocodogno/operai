import { StatusBadge, formatDateTime } from '@operai/ui'
import { meetingHref } from '../lib/meetingsLookup'
import type { ScheduledMeeting } from '../lib/types'
import { strings } from '../strings'

/**
 * ScheduledMeetingLine — one meeting scheduled from a task (specs/20261126-meeting-scheduling AC-6.6, AC-6.7, A1).
 * Every reader sees "Scheduled meeting: <date-time>" (and the Cancelled badge). `title` is given ONLY for a meeting
 * the reader can open (meetings-api's lookup answered for it); then the line adds the title as a link. Without it the
 * line is plain text with no link and nothing focusable. Content only: `TaskRow` wraps each `meta` entry in its own
 * paragraph. A plain anchor to a page of another app (the shell routes it), its href built from the id.
 */
export default function ScheduledMeetingLine({ meeting, title }: { meeting: ScheduledMeeting; title?: string }) {
  return (
    <span data-testid={`scheduled-meeting-${meeting.meetingId}`}>
      {strings.tasks.scheduledMeeting(formatDateTime(meeting.plannedStart))}
      {title !== undefined && (
        <>
          {' · '}
          <a className="link" href={meetingHref(meeting.meetingId)} data-testid={`scheduled-meeting-${meeting.meetingId}-link`}>
            {title}
          </a>
        </>
      )}
      {meeting.cancelled && (
        <>
          {' '}
          <StatusBadge status="voided" data-testid={`scheduled-meeting-${meeting.meetingId}-cancelled`}>
            {strings.activities.meetingCancelled}
          </StatusBadge>
        </>
      )}
    </span>
  )
}

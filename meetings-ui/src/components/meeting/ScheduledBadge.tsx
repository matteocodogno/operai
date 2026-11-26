import { Badge, Icon } from '@operai/ui'
import { strings } from '../../strings'

/**
 * The mark of a meeting that has a calendar event. "Scheduled" is a flag, not a status (the meeting stays a
 * `draft`), so it is a plain `Badge` with the `calendar` glyph, and this is the one place that owns its label and
 * glyph so that every surface (header, lists, host panels) shows it identically (design.md Conventions, #29).
 */
export default function ScheduledBadge({ className }: { className?: string }) {
  return (
    <Badge tone="accent" glyph={<Icon name="calendar" />} {...(className !== undefined ? { className } : {})}>
      {strings.meeting.scheduled}
    </Badge>
  )
}

import { Card, FactList } from '@operai/ui'
import type { MeetingFormat, MeetingLanguage } from '../../lib/types'
import { strings } from '../../strings'

/**
 * The Invitation card of the schedule form (design.md S1 §5; AC-1.7, AC-3.1, AC-3.2): read-only, and itself the disclosure of
 * what the invitation will say, so no banner repeats it. The recording notice is the server's text for the chosen language
 * (the preflight's `recordingNotice`, one constant shared with the event description): it is shown as a quotation, in its own
 * language (`lang`), and is never written in the UI. `notice` is null until the preflight has answered.
 */
export function InvitationCard({
  invitees,
  notice,
  language,
  format,
}: {
  /** People other than the creator who receive a Google Calendar invitation. */
  invitees: number
  notice: string | null
  language: MeetingLanguage
  format: MeetingFormat
}) {
  const t = strings.schedule.invitation
  return (
    <Card title={t.title} data-testid="meetings-schedule-invitation">
      <FactList
        testId="meetings-schedule-invitation-facts"
        items={[
          { id: 'invitees', term: t.facts.invitees, value: t.invitees(invitees) },
          ...(notice !== null
            ? [
                {
                  id: 'notice',
                  term: t.facts.notice,
                  value: (
                    <blockquote lang={language} className="m-0" data-testid="meetings-schedule-notice">
                      {notice}
                    </blockquote>
                  ),
                },
              ]
            : []),
          {
            id: 'videoCall',
            term: t.facts.videoCall,
            value: <span data-testid="meetings-schedule-video">{format === 'online' ? t.videoCall : t.noVideoCall}</span>,
          },
        ]}
      />
    </Card>
  )
}

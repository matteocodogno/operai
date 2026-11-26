/**
 * statusMeanings — the ONE place meetings-ui maps its domain states to the suite's status
 * dictionary (`STATUS` in @operai/ui, INC-23; design.md Conventions › Statuses). The meaning
 * picks the badge's tone and icon; the label is this app's (`strings.common.status`).
 *
 * A flag that is not a status ("Edited", "AI-generated", "Based on an earlier version", role,
 * source, language, "Scheduled") is a plain `Badge`, never a `StatusBadge`.
 */
import type { StatusMeaning } from '@operai/ui'
import type { DerivedStatus, InviteeAnswer, SummaryStatus } from './types'

export const MEETING_STATUS_MEANING: Record<DerivedStatus, StatusMeaning> = {
  draft: 'draft',
  recording: 'pending',
  // Recording stopped without being saved: someone has to decide what to do with what was captured.
  interrupted: 'attention',
  processing: 'pending',
  ready: 'settled',
  failed: 'failed',
  // No longer counts: its event was cancelled (specs/20261126-meeting-scheduling design.md Conventions).
  cancelled: 'voided',
}

export const SUMMARY_STATUS_MEANING: Record<SummaryStatus, StatusMeaning> = {
  generating: 'pending',
  ready: 'settled',
  failed: 'failed',
}

/**
 * An invitee's answer is the status of the invitation (AC-5.4). The label is always words with the glyph:
 * colour never carries it alone.
 */
export const ANSWER_MEANING: Record<InviteeAnswer, StatusMeaning> = {
  accepted: 'active',
  declined: 'failed',
  tentative: 'info',
  noAnswer: 'pending',
}

/** The key of each answer's text in `strings.participants.answer` (`noAnswer` is worded "No answer", key `none`). */
export const ANSWER_LABEL_KEY = {
  accepted: 'accepted',
  declined: 'declined',
  tentative: 'tentative',
  noAnswer: 'none',
} as const satisfies Record<InviteeAnswer, string>

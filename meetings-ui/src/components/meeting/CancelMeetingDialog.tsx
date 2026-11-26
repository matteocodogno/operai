import { ConfirmDialog } from '@operai/ui'
import { useRef, useState } from 'react'
import { ApiError } from '../../lib/api'
import { cancelMeeting } from '../../lib/meetingsApi'
import { scheduleErrorMessage } from '../../lib/scheduleErrors'
import type { Meeting } from '../../lib/types'
import { strings } from '../../strings'

export type CancelMeetingDialogProps = {
  meetingId: string
  /** The server cancelled the event and the meeting: its new view. The page closes the dialog and shows it (AC-4.3). */
  onCancelled: (meeting: Meeting) => void
  /**
   * The meeting is no longer a scheduled draft (409 `not_draft`, `not_scheduled` or `already_cancelled`): the page the
   * person is looking at is out of date. The message stays inline; the page may reload behind the dialog.
   */
  onStale?: () => void
  onClose: () => void
}

/** The 409 codes that mean "this meeting cannot be cancelled any more, whoever did it". */
const STALE_CODES = new Set(['not_draft', 'not_scheduled', 'already_cancelled'])

/**
 * CancelMeetingDialog — the creator's Cancel meeting on a scheduled draft (S3c, F6; AC-4.3, A3). A danger
 * `ConfirmDialog` whose dismiss button is "Keep meeting", so it cannot be mistaken for the action. Confirming cancels
 * the calendar event (Google tells the invitees) and then the meeting. When Google cannot be reached or refuses (503,
 * 502) nothing changed: the sentence "The meeting was not cancelled" shows inline, the dialog stays open and the same
 * confirm can be pressed again. Wraps the library dialog the way `SeparateSpeakerDialog` does, because a plain
 * `ConfirmDialog` cannot call the API or word the failure.
 */
export default function CancelMeetingDialog({ meetingId, onCancelled, onStale, onClose }: CancelMeetingDialogProps) {
  const t = strings.meeting.cancel
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // `busy` is state: two clicks inside one render would both pass it. The ref closes that gap, so a double press
  // sends one cancel.
  const inFlight = useRef(false)

  const confirm = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setFailure(null)
    setBusy(true)
    try {
      onCancelled(await cancelMeeting(meetingId))
    } catch (error) {
      setFailure(scheduleErrorMessage(error, 'cancel'))
      if (error instanceof ApiError && error.status === 409 && error.code !== undefined && STALE_CODES.has(error.code)) {
        onStale?.()
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title={t.title}
      tone="danger"
      confirmLabel={t.action}
      busyLabel={t.busy}
      cancelLabel={t.keep}
      closeLabel={strings.common.close}
      busy={busy}
      error={failure}
      onConfirm={() => void confirm()}
      onCancel={onClose}
      testIdPrefix="meetings-cancel-meeting"
    >
      {t.body}
    </ConfirmDialog>
  )
}

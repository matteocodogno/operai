import { useState } from 'react'
import { commonRefusal, deskRefusalOf } from '../lib/deskApi'
import type { DeskRefusal } from '../lib/deskApi'
import { errorMessage } from '../lib/errors'
import { strings } from '../strings'

/**
 * useDeskWrite — the one request a dialog of the Desk card makes: busy while it runs, its error line, and what every dialog
 * answers the same way (specs/20261221-service-desk design F9). A project closed or cancelled meanwhile (409
 * `project_not_open`) blocks the dialog for good and tells the card, which reads again once the dialog closes. A dialog words
 * its own refusals in `onRefusal`, returning true for one it handled.
 */
export function useDeskWrite({
  onClosedRefused,
  closedMessage = strings.desk.errors.projectClosedChange,
}: {
  onClosedRefused: () => void
  closedMessage?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState(false)

  /** Nothing in this dialog can be sent any more, and why. */
  const block = (message: string) => {
    setBlocked(true)
    setError(message)
  }

  const send = <T>(
    request: () => Promise<T>,
    onDone: (answer: T) => void,
    onRefusal: (refusal: DeskRefusal | null, failure: unknown) => boolean = () => false,
  ) => {
    setBusy(true)
    setError(null)
    request().then(onDone, (failure: unknown) => {
      setBusy(false)
      const refusal = deskRefusalOf(failure)
      if (onRefusal(refusal, failure)) return
      if (refusal === 'project_not_open') {
        block(closedMessage)
        return onClosedRefused()
      }
      setError(commonRefusal(failure) ?? errorMessage(failure))
    })
  }

  return { busy, error, blocked, block, setError, send }
}

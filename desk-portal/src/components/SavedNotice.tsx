/** On the ticket just saved: that it was, or which files were not (design § S7). */
import { Banner } from '@operai/ui'
import { useStrings } from '../lib/localeContext'
import { MAX_STORED_FILES } from '../lib/newTicket'
import type { Saved } from '../lib/saveTicket'

export function SavedNotice({ saved, onDismiss }: { saved: Extract<Saved, { kind: 'saved' }>; onDismiss: () => void }) {
  const { editTicket: t, newTicket } = useStrings()
  const { failed, why } = saved
  if (failed.length === 0) {
    return (
      <Banner tone="success" compact autoDismiss dismissible={false} onDismiss={onDismiss}>
        {t.saved}
      </Banner>
    )
  }
  return (
    <Banner tone="warning">
      <p className="wrap-anywhere">{t.filesNotSaved(failed.join(', '))}</p>
      {why && (
        <p>
          {why.kind === 'rate'
            ? newTicket.fileLimit(why.minutes)
            : why.kind === 'full'
              ? t.fullTicket(MAX_STORED_FILES)
              : newTicket.filesCannotBeSaved}
        </p>
      )}
    </Banner>
  )
}

/** On a ticket just created: its files on their way, and those that did not arrive (design § S5). */
import { Banner, Button } from '@operai/ui'
import { useEffect, useRef } from 'react'
import { useUnsavedWork } from '../lib/leaveGuard'
import { useStrings } from '../lib/localeContext'
import { useSession } from '../lib/session'
import { useTicketUploads, useUploadStore } from '../lib/uploads'

type Props = {
  uploadsKey: string
  deskId: string
  ticketId: string
  editable: boolean
  onLeftOut: () => void
}

export function UploadStatus({ uploadsKey, deskId, ticketId, editable, onLeftOut }: Props) {
  const t = useStrings().newTicket
  const { request } = useSession()
  const store = useUploadStore()
  const { notice, run } = useTicketUploads(uploadsKey)
  useUnsavedWork(run !== null, () => store.drop(uploadsKey))

  // A notice is said on this visit only.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      queueMicrotask(() => {
        if (!here.current) store.clearNotice(uploadsKey)
      })
    }
  }, [store, uploadsKey])

  const stopped = run?.stopped ?? null
  const over = stopped?.kind === 'expired' || stopped?.kind === 'not_open'
  const why =
    stopped?.kind === 'rate'
      ? t.fileLimit(stopped.minutes)
      : stopped?.kind === 'storage'
        ? t.filesCannotBeSaved
        : stopped?.kind === 'expired' && editable
          ? t.addWithEdit
          : over
            ? t.cannotAdd
            : null

  return (
    <>
      {notice === 'sent' && (
        <Banner tone="success" compact autoDismiss dismissible={false} onDismiss={() => store.clearNotice(uploadsKey)}>
          {t.sent}
        </Banner>
      )}
      {notice === 'already' && <Banner tone="info">{t.alreadySent}</Banner>}
      {/* There before it has something to say, so that what it says is announced. */}
      <p role="status" className={run?.progress ? 'text-soft' : 'sr-only'}>
        {run?.progress && t.uploading(run.progress.n, run.progress.total)}
      </p>
      {run && !run.progress && (
        <Banner
          tone="warning"
          actions={
            <>
              {!over && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => store.retry(uploadsKey, { deskId, ticketId, request })}
                >
                  {t.tryAgain}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  store.drop(uploadsKey)
                  onLeftOut()
                }}
              >
                {t.leaveOut}
              </Button>
            </>
          }
        >
          <p className="wrap-anywhere">
            {t.notUploaded(
              run.items
                .filter((item) => !item.done)
                .map((item) => item.name)
                .join(', '),
            )}
          </p>
          {why && <p>{why}</p>}
        </Banner>
      )}
    </>
  )
}

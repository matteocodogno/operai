/** A ticket's attachments, to download (design § S5). Its pictures are in the text. */
import { AttachmentList, Banner, type AttachmentItem } from '@operai/ui'
import { useEffect, useRef, useState } from 'react'
import { openDownload } from '../lib/download'
import { useStrings } from '../lib/localeContext'
import { useSession } from '../lib/session'
import { fileUrlPath, isRefusedWith, readFileUrl } from '../lib/tickets'
import type { PortalFile } from '../lib/types'

type Problem = { name: string; gone: boolean }

export function TicketFiles({
  deskId,
  ticketId,
  files,
  onGone,
}: {
  deskId: string
  ticketId: string
  files: PortalFile[]
  /** The file, or the ticket, is no longer there: read the ticket again. */
  onGone: () => void
}) {
  const { request } = useSession()
  const t = useStrings().tickets
  const [problem, setProblem] = useState<Problem | null>(null)
  const attachments = files.filter((file) => file.kind === 'attachment')
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  const download = async ({ id, name }: AttachmentItem) => {
    setProblem(null)
    try {
      const url = readFileUrl(await request(fileUrlPath(deskId, ticketId, id)))
      // The answer of a page the guest has left starts nothing.
      if (here.current) openDownload(url)
    } catch (error) {
      if (!here.current) return
      const gone = isRefusedWith(error, 'file_not_found')
      if (gone || isRefusedWith(error, 'ticket_not_found')) onGone()
      setProblem({ name, gone })
    }
  }

  if (attachments.length === 0 && !problem) return null
  return (
    <section className="flex flex-col gap-2">
      <h3 className="card-title">{t.attachments}</h3>
      <div className="wrap-anywhere">
        <AttachmentList
          testIdPrefix="ticket-files"
          items={attachments.map((file) => ({ id: file.id, name: file.name, sizeBytes: file.size }))}
          onDownload={(item) => void download(item)}
          copy={{ add: '', adding: '', download: t.files.download, remove: t.files.remove }}
        />
      </div>
      {problem && (
        <Banner tone="danger">
          <span className="wrap-anywhere">
            {problem.gone ? t.files.gone(problem.name) : t.files.downloadFailed(problem.name)}
          </span>
        </Banner>
      )}
    </section>
  )
}

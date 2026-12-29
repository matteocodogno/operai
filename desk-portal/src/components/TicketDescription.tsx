/**
 * A ticket's text, read-only. The library draws React elements, never HTML and never a link, and a picture names a
 * file by id: an address is asked for only for a picture stored on THIS ticket, so nothing a person wrote can make
 * the reader's browser call anywhere.
 */
import { RichTextView, type RichTextDoc } from '@operai/ui/rich-text'
import { useCallback } from 'react'
import { useStrings } from '../lib/localeContext'
import { useSession } from '../lib/session'
import { fileUrlPath, readFileUrl } from '../lib/tickets'
import type { PortalFile } from '../lib/types'

export function TicketDescription({
  deskId,
  ticketId,
  doc,
  files,
}: {
  deskId: string
  ticketId: string
  doc: RichTextDoc
  files: PortalFile[]
}) {
  const { request } = useSession()
  const t = useStrings().tickets
  const resolve = useCallback(
    async (fileId: string) => {
      if (!files.some((file) => file.id === fileId && file.kind === 'image')) throw new Error('not a picture here')
      return readFileUrl(await request(fileUrlPath(deskId, ticketId, fileId)))
    },
    [request, deskId, ticketId, files],
  )
  return <RichTextView doc={doc} resolveImageUrl={resolve} imageCopy={t.images} checkCopy={t.check} />
}

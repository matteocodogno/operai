/** What projects-api’s portal routes answer (plan § API contracts). Grows with the pages that read more of it. */
import type { RichTextDoc } from '@operai/ui/rich-text'

export type PortalDesk = {
  id: string
  /** The project's name. */
  name: string
  /** What guests see in the header and the tab (US-10). Absent from a projects-api older than that. */
  title?: string
  /** False on a closed or cancelled project, without saying which (R-G2). */
  acceptsTickets: boolean
}

export type Me = { email: string; desks: PortalDesk[] }

/** AC-4.3, R-A1: `former` is an erased guest and only that; `unknown` is an owner that could not be found. */
export type Owner = { kind: 'guest'; name: string | null; email: string } | { kind: 'former' } | { kind: 'unknown' }

export type TicketState = 'open' | 'in_progress' | 'done'

export type PortalTicketSummary = {
  id: string
  title: string
  state: TicketState
  openedAt: string
  owner: Owner
}

export type PortalFile = {
  id: string
  kind: 'image' | 'attachment'
  name: string
  type: string
  size: number
  uploadedAt: string
  removable: boolean
}

export type PortalTicket = PortalTicketSummary & {
  /** Rebuilt by lib/safeDoc before anything draws it. */
  description: RichTextDoc | null
  /** Stored files only. */
  files: PortalFile[]
  mine: boolean
  editable: boolean
}

export type TicketPage = { items: PortalTicketSummary[]; nextCursor: string | null }

/** What a creation declares about one chosen file (plan § API contracts, `FileDecl`). */
export type FileDecl = { fileId: string; kind: 'image' | 'attachment'; name: string; type: string; size: number }

/** A declared file and the bytes that wait in the browser to be uploaded. */
export type ChosenFile = FileDecl & { file: File }

/** Where one declared file is sent: a presigned POST that lasts 60 s. */
export type Upload = { fileId: string; url: string; fields: Record<string, string> }

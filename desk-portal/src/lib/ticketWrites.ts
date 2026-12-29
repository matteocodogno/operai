/**
 * The writing of a ticket (plan § API contracts): the paths, the answers checked member by member, and the upload of
 * one file to the address projects-api signed for it.
 */
import { ApiError } from './api'
import { webAddress } from './download'
import { readTicket, ticketPath } from './tickets'
import type { PortalTicket, Upload } from './types'

export const newTicketPath = (deskId: string) => `/desks/${encodeURIComponent(deskId)}/tickets` as const

export const filesPath = (deskId: string, ticketId: string) => `${ticketPath(deskId, ticketId)}/files` as const

export const filePath = (deskId: string, ticketId: string, fileId: string) =>
  `${filesPath(deskId, ticketId)}/${encodeURIComponent(fileId)}` as const

/** `step`: `confirm` after the upload, `upload` for a new link. */
export const fileStepPath = (deskId: string, ticketId: string, fileId: string, step: 'confirm' | 'upload') =>
  `${filePath(deskId, ticketId, fileId)}/${step}` as const

const invalid = () => new ApiError(200, 'invalid_response')

export function readUpload(value: unknown): Upload {
  const { fileId, url, fields } = (value ?? {}) as Record<string, unknown>
  const address = webAddress(url)
  if (typeof fileId !== 'string' || address === null || !fields || typeof fields !== 'object') throw invalid()
  if (Object.values(fields).some((field) => typeof field !== 'string')) throw invalid()
  return { fileId, url: address, fields: fields as Record<string, string> }
}

/** The answer to a creation, new or replayed. `ticketId` is the one sent. */
export function readCreated(value: unknown, ticketId: string): { ticket: PortalTicket; uploads: Upload[] } {
  const { ticket, uploads } = (value ?? {}) as Record<string, unknown>
  if (!Array.isArray(uploads)) throw invalid()
  return { ticket: readTicket(ticket, ticketId), uploads: uploads.map(readUpload) }
}

/**
 * A presigned POST to the bucket: the signed fields first, then the file. It carries nothing of the session.
 * A refusal is a plain error, not an `ApiError`: the status is the bucket's, and its 401 or 429 says nothing of the
 * guest's session or of the portal's limits.
 */
export async function postToBucket(upload: Upload, file: File): Promise<void> {
  const form = new FormData()
  for (const [name, value] of Object.entries(upload.fields)) form.append(name, value)
  form.append('file', file)
  const response = await fetch(upload.url, { method: 'POST', body: form, redirect: 'error' })
  if (!response.ok) throw new Error('upload_refused')
}

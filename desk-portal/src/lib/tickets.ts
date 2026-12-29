/**
 * The reading of tickets: the paths, and the answers checked member by member. An answer that is not the plan's is
 * a failed read (`invalid_response`), so it can never be drawn as an empty desk or as another ticket.
 */
import { ApiError } from './api'
import { webAddress } from './download'
import { safeDoc } from './safeDoc'
import type { Owner, PortalFile, PortalTicket, PortalTicketSummary, TicketPage, TicketState } from './types'

/** The tab of the list: what is not done, or what is (AC-4.2). */
export type TicketTab = 'open' | 'done'

/** A ticket id as the services write them. `.` or `..` in a path would name another route. */
export const isTicketId = (value: string) => /^[A-Za-z0-9_-]{1,64}$/.test(value)

const deskPath = (deskId: string) => `/desks/${encodeURIComponent(deskId)}` as const

export const ticketsPath = (deskId: string, tab: TicketTab, cursor?: string) =>
  `${deskPath(deskId)}/tickets?${new URLSearchParams({ state: tab, ...(cursor !== undefined && { cursor }) })}` as const

export const ticketPath = (deskId: string, ticketId: string) =>
  `${deskPath(deskId)}/tickets/${encodeURIComponent(ticketId)}` as const

export const fileUrlPath = (deskId: string, ticketId: string, fileId: string) =>
  `${ticketPath(deskId, ticketId)}/files/${encodeURIComponent(fileId)}/url` as const

const invalid = () => new ApiError(200, 'invalid_response')

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw invalid()
  return value
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw invalid()
  return value
}

const instant = (value: unknown) => {
  if (Number.isNaN(Date.parse(text(value)))) throw invalid()
  return value as string
}

const STATES: readonly TicketState[] = ['open', 'in_progress', 'done']
const state = (value: unknown) => {
  const known = STATES.find((state) => state === value)
  if (!known) throw invalid()
  return known
}

/** Whatever is not exactly a guest or a former one is `unknown`: an owner is never shown under a guess (R-A1). */
function owner(value: unknown): Owner {
  const source = (value ?? {}) as Record<string, unknown>
  if (source['kind'] === 'former') return { kind: 'former' }
  const { email, name } = source
  if (source['kind'] !== 'guest' || typeof email !== 'string' || email === '') return { kind: 'unknown' }
  return { kind: 'guest', email, name: typeof name === 'string' && name.trim() !== '' ? name : null }
}

function summary(value: unknown): PortalTicketSummary {
  const source = object(value)
  const id = text(source['id'])
  if (!isTicketId(id)) throw invalid()
  return {
    id,
    title: text(source['title']),
    state: state(source['state']),
    openedAt: instant(source['openedAt']),
    owner: owner(source['owner']),
  }
}

export function readTicketPage(value: unknown): TicketPage {
  const source = object(value)
  return {
    items: list(source['items']).map(summary),
    nextCursor: source['nextCursor'] === null ? null : text(source['nextCursor']),
  }
}

function file(value: unknown): PortalFile {
  const source = object(value)
  const kind = source['kind']
  if (kind !== 'image' && kind !== 'attachment') throw invalid()
  if (typeof source['size'] !== 'number') throw invalid()
  return {
    id: text(source['id']),
    kind,
    name: text(source['name']),
    type: text(source['type']),
    size: source['size'],
    uploadedAt: text(source['uploadedAt']),
    removable: source['removable'] === true,
  }
}

/** `ticketId` is the one asked for: an answer about another is not this page's. */
export function readTicket(value: unknown, ticketId: string): PortalTicket {
  const source = object(value)
  const head = summary(source)
  if (head.id !== ticketId) throw invalid()
  const description = source['description'] === null ? null : safeDoc(source['description'])
  if (source['description'] !== null && description === null) throw invalid()
  return {
    ...head,
    description,
    files: list(source['files']).map(file),
    mine: source['mine'] === true,
    editable: source['editable'] === true,
  }
}

export function readFileUrl(value: unknown): string {
  const url = webAddress(object(value)['url'])
  if (url === null) throw invalid()
  return url
}

const CANNOT_SHOW = ['desk_unconfigured', 'tickets_unavailable']

/** The services cannot show tickets at all just now; anything else is a read that failed. */
export const ticketsCannotShow = (error: unknown) => error instanceof ApiError && CANNOT_SHOW.includes(error.code)

export const isRefusedWith = (error: unknown, code: string) =>
  error instanceof ApiError && error.status === 404 && error.code === code

/** Tickets as projects-api answers them (plan § API contracts), for the tests of the reading pages. */
import type { PortalFile, PortalTicket, PortalTicketSummary } from '../lib/types'

export const summary = (over: Partial<PortalTicketSummary> = {}): PortalTicketSummary => ({
  id: 'tk-1',
  title: 'The export fails',
  state: 'open',
  openedAt: '2026-12-01T10:00:00.000Z',
  owner: { kind: 'guest', name: 'Bo Rossi', email: 'bo@client.example' },
  ...over,
})

export const file = (over: Partial<PortalFile> = {}): PortalFile => ({
  id: 'file-log',
  kind: 'attachment',
  name: 'export.log',
  type: 'text/plain',
  size: 2048,
  uploadedAt: '2026-12-01T10:00:00.000Z',
  removable: false,
  ...over,
})

export const ticket = (over: Partial<PortalTicket> = {}): PortalTicket => ({
  ...summary(),
  description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'It stops at 80%.' }] }] },
  files: [],
  mine: false,
  editable: false,
  ...over,
})

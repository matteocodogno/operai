/** An answer about tickets that is not the plan's is a failed read, never an empty desk or another ticket. */
import { expect, it } from 'vitest'
import { file, ticket } from '../test-support/tickets'
import { ApiError } from './api'
import { isRefusedWith, readFileUrl, readTicket, readTicketPage } from './tickets'

it.each([
  ['a list', () => readTicketPage({})],
  ['a ticket', () => readTicket({ ...ticket(), title: 7 }, 'tk-1')],
  ['a file address', () => readFileUrl({ url: 'data:text/html,x' })],
])('fails %s that cannot be read as an invalid response', (_name, read) => {
  expect(read).toThrow(expect.objectContaining({ name: 'ApiError', code: 'invalid_response' }))
})

const invalid = expect.objectContaining({ name: 'ApiError', code: 'invalid_response' })
const read = (over: Record<string, unknown>) => readTicket({ ...ticket(), ...over }, 'tk-1')

it.each([
  ['a list', () => readTicketPage(null)],
  ['a ticket', () => readTicket(null, 'tk-1')],
  ['a file address', () => readFileUrl(null)],
])('fails %s answered as null the same way', (_name, attempt) => {
  expect(attempt).toThrow(invalid)
})

it.each([
  ['an opening date that is none', { openedAt: 'yesterday' }],
  ['a state the portal does not have', { state: 'cancelled' }],
  ['an id that cannot be part of an address', { id: '..' }],
  ['a text that is no document', { description: 'words' }],
  ['a file of another kind', { files: [file({ kind: 'video' as never })] }],
  ['a file of no size', { files: [file({ size: '3' as never })] }],
])('fails a ticket with %s', (_name, over) => {
  expect(() => readTicket({ ...ticket(), ...over }, (over as { id?: string }).id ?? 'tk-1')).toThrow(invalid)
})

it('reads a file with all it says', () => {
  expect(read({ files: [file()] }).files).toEqual([file()])
})

it.each([
  ['a kind it does not know', { kind: 'staff', email: 'ann@client.example' }],
  ['an empty address', { kind: 'guest', email: '' }],
  ['no address', { kind: 'guest', name: 'Ann' }],
])('names nobody for an owner of %s (R-A1)', (_name, owner) => {
  expect(read({ owner }).owner).toEqual({ kind: 'unknown' })
})

it.each([
  [new ApiError(404, 'desk_not_found'), true],
  [new ApiError(404, 'ticket_not_found'), false],
  [new ApiError(403, 'desk_not_found'), false],
  [Object.assign(new Error('x'), { status: 404, code: 'desk_not_found' }), false],
])('counts as that refusal only a 404 of the client with its code (%#)', (error, expected) => {
  expect(isRefusedWith(error, 'desk_not_found')).toBe(expected)
})

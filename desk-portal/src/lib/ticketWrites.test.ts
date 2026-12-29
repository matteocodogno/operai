/** What is posted to the bucket, and the answers of a write checked member by member (plan § API contracts). */
import { describe, expect, it, vi } from 'vitest'
import { ticket } from '../test-support/tickets'
import { postToBucket, readCreated, readUpload } from './ticketWrites'

const upload = { fileId: 'f-1', url: 'https://bucket.test/b', fields: { key: 'k', policy: 'p' } }
/** An answer that is not the plan's is a failed request with this code, never a value to act on. */
const unreadable = expect.objectContaining({ name: 'ApiError', code: 'invalid_response' })

describe('readUpload', () => {
  it('takes a signed upload', () => {
    expect(readUpload(upload)).toEqual(upload)
  })

  it.each([
    ['nothing', null],
    ['no file id', { ...upload, fileId: undefined }],
    ['a file id that is no text', { ...upload, fileId: 7 }],
    ['an address that is no web address', { ...upload, url: 'javascript:alert(1)' }],
    ['no fields', { ...upload, fields: undefined }],
    ['fields that are a text', { ...upload, fields: 'key=k' }],
    ['a field that is no text', { ...upload, fields: { key: 'k', size: 3 } }],
  ])('refuses %s', (_name, value) => {
    expect(() => readUpload(value)).toThrow(unreadable)
  })
})

describe('readCreated', () => {
  it.each([
    ['no uploads', {}],
    ['uploads that are no list', { uploads: {} }],
  ])('refuses %s', (_name, over) => {
    expect(() => readCreated({ ticket: ticket(), ...over }, 'tk-1')).toThrow(unreadable)
  })
})

it('posts the signed fields and then the file, and follows no redirect', async () => {
  const fetched = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetched)
  await postToBucket(upload, new File(['abc'], 'a.txt'))
  const [address, init] = fetched.mock.calls[0]!
  expect(address).toBe(upload.url)
  expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
  expect([...(init!.body as FormData).keys()]).toEqual(['key', 'policy', 'file'])
  // Nothing of the session goes to the bucket.
  expect(init!.credentials).toBeUndefined()
})

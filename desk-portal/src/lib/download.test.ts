import { describe, expect, it, vi } from 'vitest'
import { openDownload, webAddress } from './download'

describe('webAddress', () => {
  it.each(['https://t3.storageapi.dev/b/k?sig=1', 'http://localhost:9000/b/k', 'http://127.0.0.1:9000/b/k'])(
    'accepts the bucket’s link %s',
    (value) => expect(webAddress(value)).toBe(value),
  )

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'blob:https://a/b',
    '//evil.example/x',
    '/relative',
    'http://evil.example/x',
    'ftp://localhost/b/k',
    'ws://127.0.0.1:9000/b/k',
    '',
    null,
    7,
    // A list reads as its one address when made into a string.
    ['https://t3.storageapi.dev/b/k'],
  ])('refuses %s', (value) => expect(webAddress(value)).toBeNull())
})

describe('openDownload', () => {
  const opened = (url: string) => {
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { assign } })
    openDownload(url)
    return assign.mock.calls
  }

  it('opens a web address in this tab', () => {
    expect(opened('https://t3.storageapi.dev/b/k?sig=1')).toEqual([['https://t3.storageapi.dev/b/k?sig=1']])
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'http://evil.example/x', '//evil.example/x', ''])(
    'opens nothing for %s',
    (url) => expect(opened(url)).toEqual([]),
  )
})

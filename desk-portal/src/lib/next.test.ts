/** Where a guest is sent after signing in (design § US-3 step 1): a path of the portal, never anywhere else. */
import { describe, expect, it } from 'vitest'
import { safeNext } from './next'

describe('safeNext', () => {
  it.each(['/d/abc', '/d/abc?state=done', '/d/abc/t/t1#top', '/'])('keeps %j', (path) => {
    expect(safeNext(path)).toBe(path)
  })

  it.each([
    '//evil.test',
    '//evil.test/d/x',
    '/\\evil.test',
    '/\t/evil.test',
    '/\n/evil.test',
    '/..//evil.test',
    '/%2e%2e//evil.test',
    'https://evil.test/d/x',
    'javascript:alert(1)',
    'd/abc',
    '',
    '/sign-in',
    '/sign-in?next=%2Fd%2Fx',
  ])('refuses %j', (path) => {
    expect(safeNext(path)).toBeUndefined()
  })

  it.each([undefined, null, 3, ['/d/x'], { pathname: '/d/x' }])('refuses %j, which is no string', (value) => {
    expect(safeNext(value)).toBeUndefined()
  })
})

describe('safeNext with characters a URL would rewrite', () => {
  it.each(['/d/a\tb', '/d/a\nb', '/d\\abc', '/d/a\u0001', '/d/a\u007f'])(
    'refuses %j rather than go elsewhere',
    (path) => {
      expect(safeNext(path)).toBeUndefined()
    },
  )

  it('keeps a space, written as a URL writes it, and two slashes further on', () => {
    expect(safeNext('/d/x?q=a b')).toBe('/d/x?q=a%20b')
    expect(safeNext('/d/x?q=//')).toBe('/d/x?q=//')
  })
})

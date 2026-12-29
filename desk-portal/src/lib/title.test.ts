// @vitest-environment node
/** The title guests see (US-10): the last-resort one, the question to the server, and which one is shown. */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILT_IN_TITLE, readDefaultTitle, shownTitle, type TitleSituation } from './title'

describe('the built-in title', () => {
  it('is the spec’s, and is what index.html shows before anything runs', () => {
    expect(BUILT_IN_TITLE).toBe('Service desk WellD')
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf-8')
    expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toBe(BUILT_IN_TITLE)
  })
})

describe('asking the server for the default title', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('takes what the server says, as written', async () => {
    await expect(readDefaultTitle(async () => ({ title: ' Aiuto <b>x</b> ' }))).resolves.toEqual({
      title: ' Aiuto <b>x</b> ',
      answered: true,
    })
  })

  it.each([
    ['fails (a 404 of an older server)', () => Promise.reject(new Error('404'))],
    ['answers nothing', async () => undefined],
    ['answers no title', async () => ({})],
    ['answers an empty one', async () => ({ title: '  ' })],
    ['answers a number', async () => ({ title: 7 })],
  ])('falls back to the built-in one, to be asked again, when it %s', async (_name, ask) => {
    await expect(readDefaultTitle(ask)).resolves.toEqual({ title: BUILT_IN_TITLE, answered: false })
  })

  it('gives up after 5 s, aborts the question and ignores a late answer', async () => {
    let answer!: (value: unknown) => void
    let signal!: AbortSignal
    const got: unknown[] = []
    void readDefaultTitle((given) => {
      signal = given
      return new Promise((resolve) => {
        answer = resolve
      })
    }).then((value) => got.push(value))

    await vi.advanceTimersByTimeAsync(4999)
    expect(got).toEqual([])
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(got).toEqual([{ title: BUILT_IN_TITLE, answered: false }])
    expect(signal.aborted).toBe(true)
    answer({ title: 'Too late' })
    await vi.advanceTimersByTimeAsync(0)
    expect(got).toHaveLength(1)
  })

  it('leaves no timer behind once answered', async () => {
    await readDefaultTitle(async () => ({ title: 'T' }))
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('which title is shown', () => {
  const at = (over: Partial<TitleSituation>): string | null =>
    shownTitle({ status: 'signed_in', checking: false, stale: false, claim: null, defaultTitle: 'Default', ...over })
  const desk = { own: 'Acme help' }
  const byDefault = { own: null }

  it('is none for a signed-in guest or before /me until a screen says which', () => {
    expect(at({ status: 'loading' })).toBeNull()
    expect(at({ status: 'signed_in' })).toBeNull()
  })

  it('is what the screen on show says: a desk’s own, or the default', () => {
    expect(at({ claim: desk })).toBe('Acme help')
    expect(at({ claim: byDefault })).toBe('Default')
    expect(at({ claim: byDefault, status: 'loading' })).toBe('Default')
  })

  it.each(['signed_out', 'no_desk', 'failed'] as const)(
    'is the default when %s, whatever a screen still says',
    (status) => {
      expect(at({ status, claim: desk })).toBe('Default')
      expect(at({ status })).toBe('Default')
    },
  )

  it('is none while a restored page asks who is there, and the default once that failed', () => {
    for (const status of ['signed_in', 'no_desk', 'signed_out'] as const) {
      expect(at({ status, checking: true, claim: desk })).toBeNull()
      expect(at({ status, checking: true, stale: true, claim: desk })).toBe('Default')
    }
  })

  it('keeps the desk’s when a later read fails with the page still on show', () => {
    expect(at({ stale: true, claim: desk })).toBe('Acme help')
  })

  it('is none, never a guess, while the default is wanted and not yet known', () => {
    expect(at({ status: 'signed_out', defaultTitle: null })).toBeNull()
    expect(at({ claim: byDefault, defaultTitle: null })).toBeNull()
    expect(at({ claim: desk, defaultTitle: null })).toBe('Acme help')
  })
})

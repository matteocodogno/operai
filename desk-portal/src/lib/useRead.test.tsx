// @vitest-environment jsdom
/** One read per screen: when it is asked again (AC-6.7). */
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useRead } from './useRead'

function reading() {
  let n = 0
  const load = vi.fn(async () => (n += 1))
  const view = renderHook(() => useRead(load))
  const shows = (data: number) => waitFor(() => expect(view.result.current.read).toEqual({ status: 'ok', data }))
  return { load, shows, ...view }
}

const pageShow = (persisted: boolean) =>
  act(async () => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })))

describe('useRead', () => {
  it('asks again each time it is told to, not only the first', async () => {
    const { result, shows } = reading()
    await shows(1)
    act(() => result.current.reload())
    await shows(2)
    act(() => result.current.reload())
    await shows(3)
  })

  it('asks again for a page brought back from the Back cache, and not for one only shown', async () => {
    const { load, shows } = reading()
    await shows(1)
    await pageShow(false)
    expect(load).toHaveBeenCalledTimes(1)
    await pageShow(true)
    await shows(2)
  })
})

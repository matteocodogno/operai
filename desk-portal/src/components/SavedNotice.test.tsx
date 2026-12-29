// @vitest-environment jsdom
/** What is said on the ticket just saved (design § S7). */
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { LocaleProvider } from './LocaleProvider'
import { SavedNotice } from './SavedNotice'

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
  vi.useFakeTimers()
})
afterEach(() => void vi.useRealTimers())

describe('a save with every file', () => {
  it('is confirmed with nothing to press, and the confirmation takes itself away', async () => {
    const dismiss = vi.fn()
    render(
      <LocaleProvider>
        <SavedNotice saved={{ kind: 'saved', ticket: null, failed: [], why: null }} onDismiss={dismiss} />
      </LocaleProvider>,
    )
    expect(screen.getByRole('status').textContent).toBe(catalogs.en.editTicket.saved)
    expect(screen.queryByRole('button')).toBeNull()
    expect(dismiss).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(dismiss).toHaveBeenCalledOnce()
  })
})

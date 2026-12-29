// @vitest-environment jsdom
/** Which screen takes the focus, and what it tells the frame about the tab (design § Accessibility). */
import { render, renderHook } from '@testing-library/react'
import { createElement, StrictMode, useRef, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetScreens, useDocumentTitle, useScreenFocus, useTabTitle } from './screens'
import { FrameTitleContext } from './title'

beforeEach(forgetScreens)

function Screen({ name }: { name: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useScreenFocus(name, heading)
  return (
    <h2 ref={heading} tabIndex={-1}>
      {name}
    </h2>
  )
}

describe('the focus on a screen', () => {
  // main.tsx renders in StrictMode, which runs each effect twice: the first screen is still the first.
  it('stays where the browser put it on the first screen, and moves to the heading of the next one', () => {
    const view = render(<Screen name="desk:a" />, { wrapper: StrictMode })
    expect(document.activeElement).toBe(document.body)
    view.rerender(<Screen name="ticket:1" />)
    expect(document.activeElement?.textContent).toBe('ticket:1')
  })

  it('asks nothing of a screen that has no heading to focus', () => {
    const none = { current: null }
    const view = renderHook(({ screen }) => useScreenFocus(screen, none), { initialProps: { screen: 'a' } })
    expect(() => view.rerender({ screen: 'b' })).not.toThrow()
  })
})

describe('the name of a screen on the tab', () => {
  it('follows the screen while the page stays, and is taken back when it leaves', () => {
    const nameScreen = vi.fn()
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(FrameTitleContext.Provider, { value: { claim: () => {}, nameScreen } }, children)
    const view = renderHook(({ screen }) => useTabTitle(screen), { initialProps: { screen: 'Sign in' }, wrapper })
    expect(nameScreen).toHaveBeenLastCalledWith('Sign in')
    view.rerender({ screen: 'Enter the code' })
    expect(nameScreen).toHaveBeenLastCalledWith('Enter the code')
    view.unmount()
    expect(nameScreen).toHaveBeenLastCalledWith(null)
  })
})

describe('the tab before any title is known', () => {
  it('keeps what the page was served with', async () => {
    vi.resetModules()
    const fresh = await import('./screens')
    document.title = 'As served'
    renderHook(() => fresh.useDocumentTitle(null, null, 'Fallback'))
    expect(document.title).toBe('As served')
  })

  it('falls back once a title that was there is gone', () => {
    const view = renderHook(({ title }) => useDocumentTitle(null, title, 'Fallback'), {
      initialProps: { title: 'Acme help' as string | null },
    })
    view.rerender({ title: null })
    expect(document.title).toBe('Fallback')
  })
})

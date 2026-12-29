// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocale, type LocaleState } from '../lib/localeContext'
import { LocaleProvider } from './LocaleProvider'

beforeEach(() => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

describe('LocaleProvider', () => {
  // The library's formatters read `<html lang>` while a page renders: it must be right by then, not after.
  it('has `<html lang>` on the new language already while the pages are drawn again', () => {
    let locale!: LocaleState
    function Page() {
      locale = useLocale()
      return <p data-testid="lang-while-drawing">{document.documentElement.lang}</p>
    }
    render(
      <LocaleProvider>
        <Page />
      </LocaleProvider>,
    )
    const drawn = () => screen.getByTestId('lang-while-drawing').textContent
    expect(drawn()).toBe('en')
    act(() => locale.setLocale('it'))
    expect(drawn()).toBe('it')
  })
})

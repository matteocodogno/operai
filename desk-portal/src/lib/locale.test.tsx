// @vitest-environment jsdom
/**
 * The guest's language (design § US-8): the browser's at first, a choice that stays on this browser, switched in
 * place so that nothing typed is lost. Storage that is blocked or full must not break any of it.
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../components/LocaleProvider'
import { LOCALE_STORAGE_KEY, initialLocale } from './locale'
import { useLocale, useStrings } from './localeContext'

const browserSpeaks = (...languages: string[]) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)

describe('initialLocale', () => {
  it.each([
    [['it-CH', 'en'], 'it'],
    [['de-CH', 'it'], 'it'],
    [['de-CH', 'fr'], 'en'],
    [[], 'en'],
  ])('follows a browser speaking %j: %s', (languages, expected) => {
    browserSpeaks(...languages)
    expect(initialLocale()).toBe(expected)
  })

  it('prefers the choice made before', () => {
    browserSpeaks('en-GB')
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'it')
    expect(initialLocale()).toBe('it')
  })

  it('ignores a stored value that is not a language of the portal', () => {
    browserSpeaks('it')
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de')
    expect(initialLocale()).toBe('it')
  })

  it('follows the browser when storage cannot be read', () => {
    browserSpeaks('it')
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    expect(initialLocale()).toBe('it')
  })
})

function Probe() {
  const { locale, setLocale } = useLocale()
  return (
    <>
      <p>{useStrings().frame.privacyNotice}</p>
      <input aria-label="draft" />
      <button onClick={() => setLocale(locale === 'en' ? 'it' : 'en')}>switch</button>
    </>
  )
}

const mount = () =>
  render(
    <LocaleProvider>
      <Probe />
    </LocaleProvider>,
  )

describe('LocaleProvider', () => {
  it('says the language of the page before anything is shown', () => {
    browserSpeaks('it-IT')
    mount()
    expect(document.documentElement.lang).toBe('it')
    expect(screen.getByText('Informativa sulla privacy')).toBeTruthy()
    // Nothing was chosen, so nothing is remembered.
    expect(window.localStorage.length).toBe(0)
  })

  it('switches in place, keeps what was typed, and remembers the choice', async () => {
    browserSpeaks('en')
    mount()
    const draft = screen.getByRole<HTMLInputElement>('textbox', { name: 'draft' })
    await userEvent.type(draft, 'half a sentence')

    await userEvent.click(screen.getByRole('button', { name: 'switch' }))

    expect(screen.getByText('Informativa sulla privacy')).toBeTruthy()
    expect(document.documentElement.lang).toBe('it')
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('it')
    expect(screen.getByRole('textbox', { name: 'draft' })).toBe(draft)
    expect(draft.value).toBe('half a sentence')
  })

  it('still switches when the choice cannot be stored', async () => {
    browserSpeaks('en')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    mount()
    await act(async () => screen.getByRole('button', { name: 'switch' }).click())
    expect(screen.getByText('Informativa sulla privacy')).toBeTruthy()
    expect(document.documentElement.lang).toBe('it')
  })
})

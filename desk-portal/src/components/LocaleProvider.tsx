import type { Locale } from '@operai/ui'
import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { applyLocale, initialLocale, storeLocale } from '../lib/locale'
import { LocaleContext } from '../lib/localeContext'

/** Holds the language above the router: switching it re-renders the pages and remounts nothing. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setState] = useState<Locale>(() => {
    const first = initialLocale()
    // Now, not in an effect: what renders below formats dates in this language.
    applyLocale(first)
    return first
  })
  const setLocale = useCallback((next: Locale) => {
    // Before the re-render, for the same reason.
    applyLocale(next)
    storeLocale(next)
    setState(next)
  }, [])
  // A remount of the root (StrictMode, a test) must leave the attribute in place.
  useLayoutEffect(() => applyLocale(locale), [locale])
  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale])
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
}

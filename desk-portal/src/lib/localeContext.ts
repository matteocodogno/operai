import type { Locale } from '@operai/ui'
import { createContext, useContext } from 'react'
import { catalogs, type Strings } from '../strings'

export type LocaleState = { locale: Locale; setLocale: (next: Locale) => void }

export const LocaleContext = createContext<LocaleState | null>(null)

export function useLocale(): LocaleState {
  const state = useContext(LocaleContext)
  if (!state) throw new Error('useLocale needs a LocaleProvider')
  return state
}

/**
 * The catalog of the language on screen. Keep a code or a value in state, never a sentence taken from here, so a
 * switch retranslates what is already shown.
 */
export const useStrings = (): Strings => catalogs[useLocale().locale]

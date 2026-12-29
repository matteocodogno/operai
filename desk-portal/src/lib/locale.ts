/**
 * The guest's language. The ONLY thing the portal keeps in the browser's storage: no address, no ticket text, no
 * session (the session is a cookie that scripts cannot read). lib/boundaries.test.ts holds that.
 */
import { LOCALES, resolveLocale, type Locale } from '@operai/ui'

export const LOCALE_STORAGE_KEY = 'desk-portal-locale'

/** The language chosen before on this browser, else the browser's own (Italian, or else English). */
export function initialLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY)
    const chosen = LOCALES.find((locale) => locale === stored)
    if (chosen) return chosen
  } catch {
    // Storage is blocked: the choice lives for this page only.
  }
  return resolveLocale()
}

/** `<html lang>` is what screen readers and the library's formatters read. */
export function applyLocale(locale: Locale): void {
  document.documentElement.setAttribute('lang', locale)
}

export function storeLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  } catch {
    // As above: a blocked or full storage must not stop the switch.
  }
}

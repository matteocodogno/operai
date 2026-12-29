/**
 * Every user-facing string of the portal, in English and Italian (AC-8.1). One file per namespace beside this one,
 * aggregated here; components read them with `useStrings()` and never inline copy (strings.test.ts and
 * lib/noHardcodedStrings.test.ts hold both).
 *
 * Unlike the suite's apps, the catalog is NOT chosen once with `selectStrings`: the guest switches language in
 * place, without a reload that would lose what they typed (design § US-8).
 */
import type { Locale } from '@operai/ui'
import { desks } from './desks'
import { editTicket } from './editTicket'
import { frame } from './frame'
import { newTicket } from './newTicket'
import { session } from './session'
import { signIn } from './signIn'
import { states } from './states'
import { tickets } from './tickets'

/** The English catalog: the reference every other language is checked against. */
export const en = {
  desks: desks.en,
  editTicket: editTicket.en,
  frame: frame.en,
  newTicket: newTicket.en,
  session: session.en,
  signIn: signIn.en,
  states: states.en,
  tickets: tickets.en,
}

export type Strings = typeof en

/** Typed as the English, so a missing key does not compile. */
export const it: Strings = {
  desks: desks.it,
  editTicket: editTicket.it,
  frame: frame.it,
  newTicket: newTicket.it,
  session: session.it,
  signIn: signIn.it,
  states: states.it,
  tickets: tickets.it,
}

export const catalogs: Record<Locale, Strings> = { en, it }

/** Both languages hold every sentence the portal can show (AC-8.1). */
import { readdirSync } from 'node:fs'
import { catalogGaps } from '@operai/ui'
import { describe, expect, it } from 'vitest'
import { catalogs, en, it as italian } from './strings'

type Namespace = { en: Record<string, unknown>; it: Record<string, unknown> }
const modules = import.meta.glob<Record<string, Namespace | undefined>>(['./strings/*.ts', '!./strings/index.ts'], {
  eager: true,
})
const namespaces = Object.entries(modules).map(([file, module]) => {
  const name = file.slice('./strings/'.length, -'.ts'.length)
  return [name, module[name]] as const
})

describe('strings', () => {
  it('aggregates every namespace file (one nobody wired in would be invisible)', () => {
    const files = readdirSync(new URL('./strings', import.meta.url))
      .filter((file) => file !== 'index.ts')
      .map((file) => file.slice(0, -'.ts'.length))
    expect(files.length).toBeGreaterThan(0)
    expect(Object.keys(en).sort()).toEqual(files.sort())
    expect(catalogs).toEqual({ en, it: italian })
  })

  it('the Italian catalog has every English key, with the same shape', () => {
    expect(catalogGaps(en, italian)).toEqual([])
  })

  it.each(namespaces)('%s: every English key has an Italian one, per file', (_name, namespace) => {
    expect(namespace?.en).toBeTypeOf('object')
    expect(catalogGaps(namespace?.en, namespace?.it)).toEqual([])
  })

  it('the Italian is a translation: only the one word for a ticket is the same', () => {
    const texts = (catalog: unknown, path = ''): [string, string][] =>
      typeof catalog === 'string'
        ? [[path, catalog]]
        : Object.entries(catalog as object).flatMap(([key, value]) => texts(value, `${path}.${key}`))
    const italianTexts = new Map(texts(italian))
    expect(
      texts(en)
        .filter(([path, text]) => italianTexts.get(path) === text)
        .map(([path]) => path),
    ).toEqual(['.tickets.tabTitle'])
  })

  // The title is not copy: it comes from the server, and is the same in both languages (lib/title).
  it('says what the design fixes for the frame', () => {
    expect([en.frame.privacyNotice, en.frame.skipToContent]).toEqual(['Privacy notice', 'Skip to content'])
    expect([italian.frame.privacyNotice, italian.frame.skipToContent]).toEqual([
      'Informativa sulla privacy',
      'Vai al contenuto',
    ])
  })
})

describe('the code step in Italian', () => {
  // "le abbiamo mandato" reads as the formal you, and the portal says tu.
  it('says the code went to that address', () => {
    expect(italian.signIn.sentTo('ann@client.example')).toBe(
      'Se ann@client.example ha accesso a un service desk, abbiamo mandato un codice a quell’indirizzo. È valido per 10 minuti.',
    )
  })
})

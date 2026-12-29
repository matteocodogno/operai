/**
 * Two promises about the whole of `src/`, which a later page could break without any test of its own noticing:
 * only the API client sends the session cookie (so an upload to the bucket goes without it), and only the language
 * choice is kept in the browser.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const sources = (readdirSync(SRC_DIR, { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith('test-support'))
  .map((file) => {
    // Comments may name what code may not use.
    const code = readFileSync(path.join(SRC_DIR, file), 'utf-8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, '')
    return [file.split(path.sep).join('/'), code] as const
  })

const using = (pattern: RegExp) => sources.filter(([, code]) => pattern.test(code)).map(([file]) => file)

describe('boundaries', () => {
  it('reads the sources (the walk is not silently empty)', () => {
    expect(sources.map(([file]) => file)).toEqual(expect.arrayContaining(['main.tsx', 'lib/api.ts', 'lib/locale.ts']))
  })

  it('sends credentials from the API client alone', () => {
    expect(using(/\bcredentials\b|withCredentials/)).toEqual(['lib/api.ts'])
  })

  // A page's own request goes through the session's `request`, or a 401, a lost desk or `no_desk` would go unseen.
  it('calls the API client from the session and sign-in alone', () => {
    expect(using(/\bportalApi\b/).sort()).toEqual([
      'components/SessionProvider.tsx',
      'components/SignInSteps.tsx',
      'lib/api.ts',
    ])
  })

  it('keeps the address and the code out of the address bar', () => {
    // The one navigation by hand is a download of a presigned file (design § S5), in lib/download.
    expect(using(/pushState|replaceState|location\.(assign|replace|href\s*=|search\s*=|hash\s*=)/)).toEqual([
      'lib/download.ts',
    ])
    const [, download] = sources.find(([file]) => file === 'lib/download.ts')!
    expect(download.match(/location\.\w+[^\n]*/g)).toEqual(['location.assign(url)'])
    expect(download).toContain('if (webAddress(url) !== null) window.location.assign(url)')
  })

  it('stores nothing but the language', () => {
    expect(using(/localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\./)).toEqual(['lib/locale.ts'])
    const [, locale] = sources.find(([file]) => file === 'lib/locale.ts')!
    expect(locale.match(/setItem\([^)]*\)/g)).toEqual(['setItem(LOCALE_STORAGE_KEY, locale)'])
  })

  it('writes nothing to the console, where an address or a ticket could end up', () => {
    expect(using(/console\./)).toEqual([])
  })
})

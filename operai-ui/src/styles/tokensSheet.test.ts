import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The font import is split from the rules (specs/20261221-service-desk-portal, R-G1): `tokens.css` is what the
 * shell and every remote load, `tokens.core.css` is what a page that serves its own fonts loads (AC-3.11).
 */
const sheet = (file: string) =>
  readFileSync(join(import.meta.dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim()

const GOOGLE_FONTS =
  "@import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Syne:wght@700;800&family=DM+Sans:wght@300;400;500&display=swap');"

describe('tokens.css', () => {
  it('is two statements and nothing else: the Google Fonts import, then the rules', () => {
    const statements = sheet('tokens.css')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    expect(statements).toEqual([GOOGLE_FONTS, "@import './tokens.core.css';"])
  })
})

describe('tokens.core.css', () => {
  it('asks for nothing from another origin: no import, and every url() is inline data', () => {
    const core = sheet('tokens.core.css')
    expect(core).not.toContain('@import')
    const urls = [...core.matchAll(/url\(\s*["']?([^)]*)/g)].map(([, target]) => target)
    expect(urls.length).toBeGreaterThan(0)
    for (const target of urls) expect(target).toMatch(/^data:/)
  })
})

describe('package exports', () => {
  it('offers both sheets: ./tokens.css as before, and ./tokens.core.css without the font import', () => {
    const { exports } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'))
    expect(exports['./tokens.css']).toBe('./src/styles/tokens.css')
    expect(exports['./tokens.core.css']).toBe('./src/styles/tokens.core.css')
  })
})

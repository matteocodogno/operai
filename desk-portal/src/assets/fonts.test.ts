/**
 * The portal's own fonts (plan § The portal's fonts): the 14 files the README records, unchanged, each declared
 * once, with their licences served beside them.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf-8')

const files = readdirSync(new URL('./fonts', import.meta.url))
  .filter((file) => file.endsWith('.woff2'))
  .sort()

const EXPECTED = (
  [
    ['dm-mono', [400, 500]],
    ['dm-sans', [300, 400, 500]],
    ['syne', [700, 800]],
  ] as const
).flatMap(([family, weights]) =>
  weights.flatMap((weight) => ['latin', 'latin-ext'].map((subset) => `${family}-${subset}-${weight}-normal.woff2`)),
)

const recorded = [
  ...read('./fonts/README.md').matchAll(/^\| `([^`]+\.woff2)` \| `[^`]+` 5\.3\.1 \| `([0-9a-f]{64})` \|/gm),
]

const faces = [...read('../styles/fonts.css').matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
  family: /font-family: '([^']+)'/.exec(body!)?.[1],
  weight: /font-weight: (\d+)/.exec(body!)?.[1],
  file: /url\('\.\.\/assets\/fonts\/([^']+)'\)/.exec(body!)?.[1],
  swap: body!.includes('font-display: swap'),
  ranged: /unicode-range:\s*U\+/.test(body!),
}))

describe('fonts', () => {
  it('holds the 14 files of the plan', () => {
    expect(files).toHaveLength(14)
    expect(files).toEqual([...EXPECTED].sort())
  })

  it('has every file as the README records it', () => {
    expect(recorded.map(([, file]) => file).sort()).toEqual(files)
    for (const [, file, sha] of recorded) {
      const actual = createHash('sha256')
        .update(readFileSync(new URL(`./fonts/${file}`, import.meta.url)))
        .digest('hex')
      expect(actual, file).toBe(sha)
    }
  })

  it('declares each file once, under the family and weight its name says', () => {
    const families: Record<string, string> = { 'dm-mono': 'DM Mono', 'dm-sans': 'DM Sans', syne: 'Syne' }
    expect(faces.map((face) => face.file).sort()).toEqual(files)
    for (const face of faces) {
      const [, slug, weight] = /^(dm-mono|dm-sans|syne)-latin(?:-ext)?-(\d+)-normal/.exec(face.file!)!
      expect([face.family, face.weight, face.swap, face.ranged], face.file).toEqual([
        families[slug!],
        weight,
        true,
        true,
      ])
    }
  })

  it('names the families the tokens ask for', () => {
    const tokens = read('../../../operai-ui/src/styles/tokens.core.css')
    for (const family of new Set(faces.map((face) => face.family))) expect(tokens).toContain(`'${family}'`)
  })

  it.each(['DMMono', 'DMSans', 'Syne'])('commits the licence of %s where the site serves it', (name) => {
    expect(read(`../../public/fonts-licences/${name}-OFL.txt`)).toContain('SIL OPEN FONT LICENSE Version 1.1')
  })
})

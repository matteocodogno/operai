/**
 * The portal as it is deployed: built once, then served by `vite preview` under the headers of vercel.json. What
 * the content policy refuses must not be in the build (R-G8, R-G11).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview, type PreviewServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { previewHeaders, type VercelConfig } from '../buildConfig.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = mkdtempSync(path.join(tmpdir(), 'desk-portal-build-'))
let server: PreviewServer

beforeAll(async () => {
  await build({ root, mode: 'production', logLevel: 'silent', build: { outDir: out, emptyOutDir: true } })
  server = await preview({ root, logLevel: 'silent', build: { outDir: out }, preview: { port: 0, host: '127.0.0.1' } })
}, 120_000)

afterAll(async () => {
  await new Promise((done) => (server ? server.httpServer.close(done) : done(undefined)))
  rmSync(out, { recursive: true, force: true })
})

const files = () => readdirSync(out, { recursive: true }) as string[]
const textOf = (extension: string) =>
  files()
    .filter((file) => file.endsWith(extension))
    .map((file) => readFileSync(path.join(out, file), 'utf-8'))
    .join('\n')

describe('the built portal', () => {
  it('has no inline script, style or handler in its document, which names no language itself', () => {
    const html = readFileSync(path.join(out, 'index.html'), 'utf-8')
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scripts.length).toBeGreaterThan(0)
    for (const [, attributes, body] of scripts) {
      expect(attributes).toContain('src="/assets/')
      expect(body!.trim()).toBe('')
    }
    expect(html).not.toMatch(/<style\b|\sstyle=|\son\w+=/)
    // The app sets it, from the choice made before or the browser.
    expect(html).not.toMatch(/<html[^>]*\slang=/)
  })

  it('asks no Google host for anything', () => {
    expect(textOf('.css') + textOf('.js') + textOf('.html')).not.toMatch(/fonts\.(googleapis|gstatic)\.com/)
  })

  it('serves the 14 fonts as files of its own, none inlined', () => {
    expect(files().filter((file) => file.endsWith('.woff2'))).toHaveLength(14)
    expect(textOf('.css')).not.toMatch(/url\(\s*['"]?(data:font|data:application|https?:)/)
  })

  it('makes every control 16 px for a touch pointer, so iOS does not zoom (R-G11)', () => {
    const css = textOf('.css')
    const rule = /@media \(pointer:\s*coarse\)\{([^{}]*)\{font-size:16px\}\}/.exec(css)
    expect(rule?.[1]?.split(',').sort()).toEqual(['.rich-text-content', 'input', 'select', 'textarea'])
    // Unlayered, so it wins over the library's own sizes whatever their specificity.
    let depth = 0
    for (const character of css.slice(0, rule!.index)) depth += character === '{' ? 1 : character === '}' ? -1 : 0
    expect(depth).toBe(0)
  })

  it.each(['/', '/sign-in', '/d/x/t/y'])(
    'is served at %s under the deployed headers, local origins aside',
    async (at) => {
      const { port } = server.httpServer.address() as AddressInfo
      const response = await fetch(`http://127.0.0.1:${port}${at}`, { headers: { Accept: 'text/html' } })
      const vercel = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf-8')) as VercelConfig
      const expected = previewHeaders(vercel, {
        apiOrigin: 'http://localhost:8086',
        bucketOrigin: 'http://localhost:9000',
      })
      expect(response.status).toBe(200)
      expect(Object.keys(expected)).toContain('Content-Security-Policy')
      for (const [name, value] of Object.entries(expected)) expect(response.headers.get(name), name).toBe(value)
      expect(response.headers.get('content-security-policy')).not.toContain('storageapi')
    },
  )
})

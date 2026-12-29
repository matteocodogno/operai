/**
 * The portal cannot be built without what every page needs (AC-3.11, plan § Environment), and a preview sends the
 * policy the deployment sends (R-G8).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildProblems, previewHeaders, type VercelConfig } from '../buildConfig.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const good = {
  VITE_PROJECTS_API_URL: 'https://projects-api.operai.welld.io',
  VITE_PRIVACY_NOTICE_URL: 'https://welld.ch/privacy',
}
const production = { production: true }
const elsewhere = { production: false }

describe('buildProblems', () => {
  it('accepts a complete environment', () => {
    expect(buildProblems(good, production)).toEqual([])
  })

  it.each(['VITE_PROJECTS_API_URL', 'VITE_PRIVACY_NOTICE_URL'] as const)('requires %s, unset or empty', (name) => {
    for (const value of [undefined, '']) {
      const problems = buildProblems({ ...good, [name]: value }, elsewhere)
      expect(problems).toHaveLength(1)
      expect(problems[0]).toContain(`${name} is required`)
    }
  })

  it.each([
    'http://welld.ch/privacy',
    'welld.ch/privacy',
    '/privacy',
    'https:welld.ch',
    'javascript:alert(1)',
    'https://user:pw@welld.ch/privacy',
    ' https://welld.ch/privacy',
    'https://',
  ])('refuses the privacy address %j', (value) => {
    expect(buildProblems({ ...good, VITE_PRIVACY_NOTICE_URL: value }, elsewhere)).toEqual([
      'VITE_PRIVACY_NOTICE_URL must be an https address',
    ])
  })

  it.each(['https://example.invalid/privacy', 'https://EXAMPLE.INVALID./p', 'https://invalid/p'])(
    'refuses the placeholder %j in production only',
    (value) => {
      const given = { ...good, VITE_PRIVACY_NOTICE_URL: value }
      expect(buildProblems(given, elsewhere)).toEqual([])
      expect(buildProblems(given, production)[0]).toContain('placeholder')
    },
  )

  it.each(['http://projects-api.operai.welld.io', 'https://api.test/portal', 'https://api.test?x=1', 'api.test'])(
    'refuses the API origin %j',
    (value) => {
      expect(buildProblems({ ...good, VITE_PROJECTS_API_URL: value }, elsewhere)[0]).toContain('VITE_PROJECTS_API_URL')
    },
  )

  it.each(['http://localhost:8086', 'http://127.0.0.1:8086/', 'https://example.invalid'])(
    'allows %j for a local build and refuses it in production',
    (value) => {
      const given = { ...good, VITE_PROJECTS_API_URL: value }
      expect(buildProblems(given, elsewhere)).toEqual([])
      expect(buildProblems(given, production)[0]).toContain('VITE_PROJECTS_API_URL')
    },
  )

  it('never repeats a value in what it says', () => {
    const given = { VITE_PROJECTS_API_URL: 'http://sentinel-a.test', VITE_PRIVACY_NOTICE_URL: 'ftp://sentinel-b.test' }
    expect(buildProblems(given, production).join()).not.toContain('sentinel')
  })
})

describe('vite build', () => {
  afterEach(() => vi.unstubAllEnvs())

  const attempt = (variables: Record<string, string>) => {
    for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value)
    return build({ root, mode: 'production', logLevel: 'silent', build: { write: false } })
  }

  it.each<[string, Record<string, string>]>([
    ['no privacy address', { VITE_PRIVACY_NOTICE_URL: '' }],
    ['a privacy address that is not https', { VITE_PRIVACY_NOTICE_URL: 'http://welld.ch/privacy' }],
    [
      'the placeholder in a production deployment',
      {
        VERCEL_ENV: 'production',
        VITE_PROJECTS_API_URL: good.VITE_PROJECTS_API_URL,
        VITE_PRIVACY_NOTICE_URL: 'https://example.invalid/privacy',
      },
    ],
  ])(
    'fails with %s',
    async (_case, variables) => {
      await expect(attempt(variables)).rejects.toThrow('VITE_PRIVACY_NOTICE_URL')
    },
    30_000,
  )

  it('fails with no API origin', async () => {
    await expect(attempt({ VITE_PROJECTS_API_URL: '' })).rejects.toThrow('VITE_PROJECTS_API_URL')
  }, 30_000)
})

const POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob: https://t3.storageapi.dev; connect-src 'self' https://projects-api.operai.welld.io https://t3.storageapi.dev; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"

const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf-8')) as VercelConfig

describe('vercel.json', () => {
  const everyPath = vercel.headers.find((entry) => entry.source === '/(.*)')?.headers ?? []
  const value = (key: string) => everyPath.find((header) => header.key === key)?.value

  it("sends the plan's exact policy and headers for every path", () => {
    expect(value('Content-Security-Policy')).toBe(POLICY)
    expect(value('X-Content-Type-Options')).toBe('nosniff')
    expect(value('X-Frame-Options')).toBe('DENY')
    expect(value('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(value('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()')
  })

  it('has one content policy only: a second entry for some path would replace or add to it', () => {
    const policies = vercel.headers.flatMap((entry) => entry.headers).filter((h) => /content-security/i.test(h.key))
    expect(policies).toHaveLength(1)
  })
})

describe('previewHeaders', () => {
  const local = { apiOrigin: 'http://localhost:8086', bucketOrigin: 'http://localhost:9000' }

  it('replaces the two outside origins and nothing else', () => {
    const headers = previewHeaders(vercel, local)
    expect(headers['Content-Security-Policy']).toBe(
      POLICY.replaceAll('https://t3.storageapi.dev', local.bucketOrigin).replace(
        'https://projects-api.operai.welld.io',
        local.apiOrigin,
      ),
    )
    expect(headers['X-Frame-Options']).toBe('DENY')
  })

  it('refuses a policy that no longer names the origins it would replace', () => {
    const changed = { headers: [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: "x 'self'" }] }] }
    expect(() => previewHeaders(changed, local)).toThrow('vercel.json')
  })
})

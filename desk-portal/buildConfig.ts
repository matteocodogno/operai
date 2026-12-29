/**
 * What the portal's build and preview require (specs/20261221-service-desk-portal, plan § Environment and § The
 * portal's content policy). Pure functions: vite.config.ts applies them, src/buildConfig.test.ts holds them.
 */

/** The two outside origins the content policy in vercel.json names. A preview replaces them with the local ones. */
const DEPLOYED_API_ORIGIN = 'https://projects-api.operai.welld.io'
const DEPLOYED_BUCKET_ORIGIN = 'https://t3.storageapi.dev'

/** projects-api and MinIO as the suite runs them locally. */
export const LOCAL_API_ORIGIN = 'http://localhost:8086'
export const LOCAL_BUCKET_ORIGIN = 'http://localhost:9000'

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1']

type Variables = Record<string, string | undefined>

/** The URL as written, or null. The `scheme://` is demanded: `new URL` alone accepts `https:host`. */
function parseUrl(value: string): URL | null {
  if (value !== value.trim() || !/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    return url.username || url.password ? null : url
  } catch {
    return null
  }
}

/** `.invalid` names exist only to stand for an address nobody has yet (RFC 2606). */
const isPlaceholderHost = (hostname: string) => /(^|\.)invalid\.?$/.test(hostname)

/**
 * Why these variables cannot be built with, one line per problem, naming the variable and the rule, never the value.
 * `[]` = they can. `production` is a deployment that real guests will open: there the placeholder address and a
 * local projects-api are refused.
 */
export function buildProblems(variables: Variables, { production }: { production: boolean }): string[] {
  const problems: string[] = []

  const api = variables.VITE_PROJECTS_API_URL
  if (!api) {
    problems.push('VITE_PROJECTS_API_URL is required: the origin of projects-api')
  } else {
    const url = parseUrl(api)
    const loopback = url !== null && url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname)
    if (!url || url.pathname !== '/' || url.search || url.hash || (url.protocol !== 'https:' && !loopback)) {
      problems.push('VITE_PROJECTS_API_URL must be an https origin with no path (http only on localhost or 127.0.0.1)')
    } else if (production && (loopback || isPlaceholderHost(url.hostname))) {
      problems.push('VITE_PROJECTS_API_URL must be the deployed https origin in a production build')
    }
  }

  const privacy = variables.VITE_PRIVACY_NOTICE_URL
  if (!privacy) {
    problems.push("VITE_PRIVACY_NOTICE_URL is required: the https address of wellD's privacy notice")
  } else {
    const url = parseUrl(privacy)
    if (!url || url.protocol !== 'https:') {
      problems.push('VITE_PRIVACY_NOTICE_URL must be an https address')
    } else if (production && isPlaceholderHost(url.hostname)) {
      problems.push('VITE_PRIVACY_NOTICE_URL is the placeholder address: a production build needs the real one')
    }
  }

  return problems
}

export type VercelConfig = { headers: { source: string; headers: { key: string; value: string }[] }[] }

/**
 * The headers `vite preview` sends: those vercel.json sends for every path, the content policy included, with only
 * the two outside origins replaced. It fails rather than preview a policy that is not the deployed one.
 */
export function previewHeaders(
  vercel: VercelConfig,
  local: { apiOrigin: string; bucketOrigin: string },
): Record<string, string> {
  const everyPath = vercel.headers.find((entry) => entry.source === '/(.*)')?.headers ?? []
  const policy = everyPath.find((header) => header.key === 'Content-Security-Policy')?.value
  if (!policy?.includes(DEPLOYED_API_ORIGIN) || !policy.includes(DEPLOYED_BUCKET_ORIGIN)) {
    throw new Error('vercel.json: the content policy for /(.*) does not name both outside origins')
  }
  return Object.fromEntries(
    everyPath.map(({ key, value }) => [
      key,
      value.replaceAll(DEPLOYED_API_ORIGIN, local.apiOrigin).replaceAll(DEPLOYED_BUCKET_ORIGIN, local.bucketOrigin),
    ]),
  )
}

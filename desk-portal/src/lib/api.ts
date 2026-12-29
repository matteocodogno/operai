/**
 * The portal's one way to projects-api (`/portal/v1/*`, plan § API contracts). It alone sends the session cookie,
 * and the path it takes starts after `/portal/v1`, so no caller can send a request with credentials anywhere else.
 * An upload to the bucket is not this: it goes to a presigned address, with plain `fetch` and no credentials.
 */
import { parseRetryAfter } from '@operai/ui'
import { apiOrigin } from '../config'

const PREFIX = '/portal/v1'

type ProblemMembers = {
  field?: string
  allowed?: unknown
  max?: number
  maxBytes?: number
  /** From `Retry-After`, in seconds, rounded up. */
  retryAfterSeconds?: number
}

/**
 * A request that did not succeed. Keep it (or its `code`) in state and take the sentence from the catalog when
 * drawing. `status` 0 = no answer at all.
 */
export class ApiError extends Error {
  readonly status: number
  /** The problem's `code`; `network`, `invalid_path`, `invalid_response`, or `unknown` when the server gave none. */
  readonly code: string
  readonly field?: string
  readonly allowed?: unknown
  readonly max?: number
  readonly maxBytes?: number
  readonly retryAfterSeconds?: number

  constructor(status: number, code: string, members: ProblemMembers = {}) {
    super(`${status} ${code}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.field = members.field
    this.allowed = members.allowed
    this.max = members.max
    this.maxBytes = members.maxBytes
    this.retryAfterSeconds = members.retryAfterSeconds
  }
}

export type ApiRequest = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
const count = (value: unknown) => (typeof value === 'number' ? value : undefined)

async function problemOf(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null)
  const problem = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const wait = parseRetryAfter(response.headers.get('Retry-After'))
  return new ApiError(response.status, text(problem.code) ?? 'unknown', {
    field: text(problem.field),
    allowed: problem.allowed,
    max: count(problem.max),
    maxBytes: count(problem.maxBytes),
    retryAfterSeconds: wait === undefined ? undefined : Math.ceil(wait / 1000),
  })
}

/**
 * `path` starts after `/portal/v1` (`/me`, `/desks/{id}/tickets?state=open`); encode every value that goes in it.
 * Resolves with the JSON body, or undefined for a 204. Rejects with `ApiError`, or with the abort's own error.
 */
export async function portalApi<T = void>(path: `/${string}`, request: ApiRequest = {}): Promise<T> {
  const { method = 'GET', body, signal } = request
  const url = new URL(`${apiOrigin()}${PREFIX}${path}`)
  // A `..` in a value taken from the address bar must not leave the portal's routes.
  if (!url.pathname.startsWith(`${PREFIX}/`)) throw new ApiError(0, 'invalid_path')

  let response: Response
  try {
    response = await fetch(url, {
      method,
      credentials: 'include',
      // Every method but GET says JSON, with a body or without: the server refuses it otherwise (CSRF, plan P2).
      headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(0, 'network')
  }

  if (!response.ok) throw await problemOf(response)
  if (response.status === 204) return undefined as T
  try {
    return (await response.json()) as T
  } catch (error) {
    if (signal?.aborted) throw error
    // It happened and the answer cannot be read: the caller must treat the outcome as unknown.
    throw new ApiError(response.status, 'invalid_response')
  }
}

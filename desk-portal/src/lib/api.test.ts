/** The one client of `/portal/v1` (plan § API contracts): where credentials go, and what a failure looks like. */
import { describe, expect, it, vi } from 'vitest'
import { ApiError, portalApi } from './api'

const answer = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers })

function fetchAnswers(response: Response | Error) {
  const mock = vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response
    return response
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

const sent = (mock: ReturnType<typeof fetchAnswers>) => {
  const [url, init] = mock.mock.calls[0]!
  return { url: String(url), init: init!, headers: new Headers(init!.headers) }
}

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ApiError)
  return error as ApiError
}

describe('portalApi requests', () => {
  it('reads from projects-api under /portal/v1, with the session cookie and nothing else', async () => {
    const mock = fetchAnswers(answer(200, { email: 'a@b.test' }))
    await expect(portalApi('/me')).resolves.toEqual({ email: 'a@b.test' })
    const { url, init, headers } = sent(mock)
    expect(url).toBe('http://localhost:8086/portal/v1/me')
    expect(init).toMatchObject({ method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store' })
    expect([...headers]).toEqual([])
    expect(init.body).toBeUndefined()
  })

  it('keeps a query and sends the abort signal', async () => {
    const mock = fetchAnswers(answer(200, {}))
    const { signal } = new AbortController()
    await portalApi('/desks/d1/tickets?state=done&limit=25', { signal })
    expect(sent(mock).url).toBe('http://localhost:8086/portal/v1/desks/d1/tickets?state=done&limit=25')
    expect(sent(mock).init.signal).toBe(signal)
  })

  it.each(['POST', 'PATCH', 'DELETE'] as const)(
    'says %s is JSON, with a body or without (the server refuses it otherwise)',
    async (method) => {
      const mock = fetchAnswers(answer(204))
      await expect(portalApi('/sign-out', { method })).resolves.toBeUndefined()
      expect(sent(mock).headers.get('Content-Type')).toBe('application/json')
      expect(sent(mock).init.body).toBeUndefined()
    },
  )

  it('sends a body as JSON', async () => {
    const mock = fetchAnswers(answer(202, {}))
    await portalApi('/sign-in/code', { method: 'POST', body: { email: 'a@b.test' } })
    expect(sent(mock).init.body).toBe('{"email":"a@b.test"}')
  })

  it.each(['/../../system/tickets', '/%2e%2e/%2E%2E/health', '/desks/../../v2', '/..', '/../v10/me'] as const)(
    'sends nothing for %j, which leaves the portal routes',
    async (path) => {
      const mock = fetchAnswers(answer(200, {}))
      expect((await failure(portalApi(path))).code).toBe('invalid_path')
      expect(mock).not.toHaveBeenCalled()
    },
  )

  it('cannot be pointed at another host', async () => {
    const mock = fetchAnswers(answer(200, {}))
    await portalApi('//evil.test/x')
    expect(new URL(sent(mock).url).host).toBe('localhost:8086')
  })
})

describe('portalApi failures', () => {
  it('carries the problem a route answers', async () => {
    fetchAnswers(
      answer(422, {
        title: 'x',
        status: 422,
        code: 'too_large',
        field: 'files',
        max: 3,
        maxBytes: 9,
        allowed: ['png'],
      }),
    )
    const error = await failure(portalApi('/x', { method: 'POST' }))
    expect(error).toMatchObject({
      status: 422,
      code: 'too_large',
      field: 'files',
      max: 3,
      maxBytes: 9,
      allowed: ['png'],
      retryAfterSeconds: undefined,
    })
  })

  it('carries how long to wait', async () => {
    fetchAnswers(answer(429, { code: 'rate_limited' }, { 'Retry-After': '90' }))
    expect((await failure(portalApi('/x'))).retryAfterSeconds).toBe(90)
  })

  it.each([
    [502, '<html>Bad gateway</html>'],
    [500, ''],
    [404, 'null'],
    [400, '{"code":7}'],
  ])('survives a %i that is no problem document', async (status, body) => {
    fetchAnswers(answer(status, body))
    expect(await failure(portalApi('/x'))).toMatchObject({ status, code: 'unknown' })
  })

  it('tells no answer from a refusal', async () => {
    fetchAnswers(new TypeError('Failed to fetch'))
    expect(await failure(portalApi('/x'))).toMatchObject({ status: 0, code: 'network' })
  })

  it('passes an abort on as itself, so a page does not report it', async () => {
    const controller = new AbortController()
    controller.abort()
    const abort = new DOMException('aborted', 'AbortError')
    fetchAnswers(abort)
    await expect(portalApi('/x', { signal: controller.signal })).rejects.toBe(abort)
  })

  it('does not read a success whose body it cannot read as an answer', async () => {
    fetchAnswers(answer(201, '<html>'))
    expect(await failure(portalApi('/x'))).toMatchObject({ status: 201, code: 'invalid_response' })
  })
})

describe('portalApi with an answer that is not quite the plan’s', () => {
  it('takes a limit only when it is a number', async () => {
    fetchAnswers(answer(422, { code: 'too_large', max: '3', maxBytes: {} }))
    expect(await failure(portalApi('/x'))).toMatchObject({ max: undefined, maxBytes: undefined })
  })

  it('passes on as itself an abort that arrives while the answer is being read', async () => {
    const controller = new AbortController()
    const abort = new DOMException('aborted', 'AbortError')
    const response = answer(200, {})
    vi.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort()
      throw abort
    })
    fetchAnswers(response)
    await expect(portalApi('/x', { signal: controller.signal })).rejects.toBe(abort)
  })
})

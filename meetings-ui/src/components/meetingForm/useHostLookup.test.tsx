/**
 * @vitest-environment jsdom
 *
 * The host lookup both meeting forms share (AC-1.1, AC-1.5, AC-1.6), against `fakeApi`.
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
  registerNavigationBlocker: vi.fn(() => () => undefined),
  usePermissions: vi.fn(() => ({ epoch: 0, apps: ['meetings'], roles: [], departments: [], permissions: [] })),
}))

import { apiFetch } from 'shell/session'
import { ApiError } from '../../lib/api'
import type { HostRef } from '../../lib/types'
import { crmDealHost, fakeApi, hostView, problem } from '../../test-support/fakeApi'
import { hostProblemOf, useHostLookup } from './useHostLookup'

const DEAL: HostRef = { app: 'crm', entityType: 'deal', entityId: 'd1' }

const serve = (routes: Parameters<typeof fakeApi>[0]) => {
  const api = fakeApi({ 'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }), ...routes })
  vi.mocked(apiFetch).mockImplementation(api)
  return api
}

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

describe('hostProblemOf', () => {
  it.each([
    [403, 'meetings_access_required', 'forbidden'],
    [404, undefined, 'notFound'],
    [422, 'host_entity_not_found', 'notFound'],
    [422, 'host_not_registered', 'notFound'],
    [503, 'host_unavailable', 'unavailable'],
    [500, undefined, 'unavailable'],
  ] as const)('%s %s -> %s', (status, code, expected) => {
    expect(hostProblemOf(new ApiError({ status, title: `Problem ${status}`, ...(code !== undefined ? { code } : {}) }))).toBe(expected)
  })

  it('a network failure is unavailable', () => {
    expect(hostProblemOf(new TypeError('Failed to fetch'))).toBe('unavailable')
  })
})

describe('useHostLookup', () => {
  it('without a host reference: no request, no problem, no host text', async () => {
    const api = serve({})
    const { result } = renderHook(() => useHostLookup(null))
    await waitFor(() => expect(api.mock.calls.length).toBeGreaterThan(0)) // the registry only
    expect(api.mock.calls.some(([input]) => String(input).includes('/hosts/'))).toBe(false)
    expect(result.current.problem).toBeNull()
    expect(result.current.lookedUp).toBeNull()
    expect(result.current.hostText).toBeNull()
  })

  it('an open record: its view, "<Entity> · <title>", no problem', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }) })
    const { result } = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(result.current.lookedUp).not.toBeNull())
    expect(result.current.lookedUp?.title).toBe('Acme renewal')
    expect(result.current.problem).toBeNull()
    await waitFor(() => expect(result.current.hostText).toMatchObject({ kind: 'open', text: 'Deal · Acme renewal' }))
  })

  it.each(['closed', 'missing'] as const)('a %s record is a notFound problem', async (state) => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView({ state, title: null, href: null }) } }) })
    const { result } = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(result.current.problem).toBe('notFound'))
  })

  it('an unavailable record is an unavailable problem', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView({ state: 'unavailable', title: null, href: null }) } }) })
    const { result } = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(result.current.problem).toBe('unavailable'))
  })

  it('403 is forbidden; 404 and the not-found codes are notFound', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 403, body: problem(403, 'meetings_access_required') }) })
    const forbidden = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(forbidden.result.current.problem).toBe('forbidden'))

    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 422, body: problem(422, 'host_not_registered') }) })
    const gone = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(gone.result.current.problem).toBe('notFound'))
  })

  it('retry looks the record up again and clears an unavailable problem', async () => {
    let calls = 0
    serve({
      'GET /hosts/:app/:type/:id': () => {
        calls += 1
        return calls === 1 ? { status: 503, body: problem(503, 'host_unavailable') } : { status: 200, body: { host: hostView() } }
      },
    })
    const { result } = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(result.current.problem).toBe('unavailable'))
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.lookedUp?.title).toBe('Acme renewal'))
    expect(result.current.problem).toBeNull()
    expect(calls).toBe(2)
  })

  it('markGone turns an open record into notFound; clearGone undoes it', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }) })
    const { result } = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(result.current.lookedUp).not.toBeNull())
    act(() => result.current.markGone())
    expect(result.current.problem).toBe('notFound')
    act(() => result.current.clearGone())
    expect(result.current.problem).toBeNull()
  })

  it('names carry the entity word of the registered host', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }) })
    const { result } = renderHook(() => useHostLookup(DEAL))
    await waitFor(() => expect(result.current.names.entity).toBe('Deal'))
  })
})

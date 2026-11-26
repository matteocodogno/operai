/**
 * @vitest-environment jsdom
 *
 * AC-6.2 (specs/20261126-meeting-scheduling, amending AC-11.7 of specs/20261104-meetings): the
 * company page has a Meetings section after Deals, the same federated panel as the deal page, with
 * the company as host ({hostApp: crm, entityType: company, entityId}). It lists the company's own
 * meetings, not its deals'. Its fallbacks keep the heading.
 */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import CrmShell from '../components/CrmShell'
import { createAppRouter } from '../router'
import { ADA, companySummary, fakeApi, page } from '../test-support/fakeApi'

const { apiFetch, hostExtension } = vi.hoisted(() => ({ apiFetch: vi.fn(), hostExtension: vi.fn() }))
vi.mock('shell/session', () => ({
  apiFetch,
  getCrmApiBaseUrl: () => 'http://crm-api.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  useSession: () => ({ data: { user: { id: ADA.id } } }),
}))
let extensionMode: 'panel' | 'fallback' = 'panel'
vi.mock('shell/extensions', () => ({
  HostExtension: (props: { fallback: ReactNode }) => {
    hostExtension(props)
    return extensionMode === 'fallback' ? <>{props.fallback}</> : <section data-testid="host-meetings-panel" />
  },
}))

beforeEach(() => {
  window.scrollTo = () => undefined
  extensionMode = 'panel'
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const mountCompany = async () => {
  apiFetch.mockImplementation(
    fakeApi({
      'GET /scope': () => ({
        status: 200,
        body: { deal: ['welld_ch'], canErase: false, financials: true, managesAll: false },
      }),
      'GET /companies/c1': () => ({
        status: 200,
        body: {
          ...companySummary(),
          legalName: null,
          street: null,
          postalCode: null,
          website: null,
          notes: null,
          version: 1,
          createdAt: '2026-10-01T10:00:00.000Z',
        },
      }),
      'GET /contacts': () => ({ status: 200, body: page([]) }),
      'GET /deals': () => ({ status: 200, body: page([]) }),
      'GET /activities': () => ({ status: 200, body: page([]) }),
    }),
  )
  window.history.pushState(null, '', '/companies/c1')
  render(<RouterProvider router={createAppRouter(undefined, CrmShell)} />)
  await screen.findByRole('heading', { level: 2, name: 'Acme SA' })
  // The page has settled once its own timeline is there.
  await screen.findByRole('heading', { level: 3, name: 'Activity' })
}

describe('CompanyDetailPage and meetings (AC-6.2)', () => {
  it('mounts meetings.hostMeetings with the company as host, after Deals and before the timeline', async () => {
    await mountCompany()

    const panel = await screen.findByTestId('host-meetings-panel')
    expect(hostExtension).toHaveBeenCalledTimes(1)
    expect(hostExtension.mock.calls[0]![0]).toMatchObject({
      name: 'meetings.hostMeetings',
      props: { hostApp: 'crm', entityType: 'company', entityId: 'c1' },
    })
    const deals = screen.getByTestId('crm-company-deals')
    const timeline = screen.getByRole('heading', { level: 3, name: 'Activity' })
    expect(deals.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(panel.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the Meetings heading when the panel falls back, and the rest of the page stays', async () => {
    extensionMode = 'fallback'
    await mountCompany()

    expect(await screen.findByTestId('crm-company-meetings-unavailable')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'Meetings' })).not.toBeNull()
    expect(screen.getByTestId('crm-company-deals')).not.toBeNull()
  })
})

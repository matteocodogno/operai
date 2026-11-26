/**
 * @vitest-environment jsdom
 *
 * A meeting activity (specs/20261126-meeting-scheduling AC-6.4, AC-6.5, AC-10.2): a cancelled meeting's activity stays and
 * carries a "Cancelled" StatusBadge (glyph and text, no strikethrough); a scheduled meeting's byline reads "Scheduled by …
 * for …", in English and Italian; an unscheduled meeting keeps the byline it always had.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import ActivityItem from './ActivityItem'
import type { Activity } from '../lib/types'
import { meetingActivity } from '../test-support/fakeApi'

/** The catalog is resolved once at import; this lets a test read the Italian one for a single render. */
const locale = vi.hoisted(() => ({ current: 'en' as 'en' | 'it' }))
vi.mock('../strings', async (importOriginal) => {
  const original = await importOriginal<typeof import('../strings')>()
  return {
    ...original,
    strings: new Proxy(original.strings, {
      get: (_target, key) => original[locale.current][key as keyof typeof original.en],
    }),
  }
})

vi.mock('shell/session', () => ({
  useSession: () => ({ data: { user: { id: 'u-other' } } }),
  apiFetch: vi.fn(),
  getCrmApiBaseUrl: () => 'http://crm-api.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
}))

const noop = () => undefined
const show = async (activity: Activity) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <ActivityItem activity={activity} onChanged={noop} onEdit={noop} onDeleted={noop} />,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  return render(<RouterProvider router={router} />)
}
const row = (meeting: Parameters<typeof meetingActivity>[0], overrides = {}) =>
  meetingActivity(meeting, overrides) as unknown as Activity

beforeEach(() => {
  locale.current = 'en'
})
afterEach(cleanup)

describe('ActivityItem — a cancelled meeting (AC-6.5, D12)', () => {
  it('shows a Cancelled badge with its glyph, after the subject, and keeps the row', async () => {
    await show(row({ scheduled: true, cancelled: true }))
    const badge = await screen.findByTestId('crm-activity-a1-cancelled')
    expect(badge.textContent).toContain('Cancelled')
    // StatusBadge's glyph is an icon beside the text: colour is never the only carrier.
    expect(badge.querySelector('svg')).not.toBeNull()
    const subject = screen.getByText('Kick-off with Acme')
    expect(subject.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The row stays, with its link, and the subject is not struck through.
    expect(screen.getByRole('link', { name: 'Open meeting' })).toBeTruthy()
    expect(subject.className).not.toMatch(/line-through/)
    expect(subject.closest('[class*="line-through"]')).toBeNull()
    expect(subject.style.textDecoration).toBe('')
  })

  it('has no badge for an open, an unscheduled or an older-server meeting', async () => {
    await show(row({ scheduled: true, cancelled: false }))
    expect(screen.queryByTestId('crm-activity-a1-cancelled')).toBeNull()
    cleanup()
    await show(row({}))
    expect(screen.queryByTestId('crm-activity-a1-cancelled')).toBeNull()
  })

  it('says Annullata in Italian', async () => {
    locale.current = 'it'
    await show(row({ scheduled: true, cancelled: true }))
    expect((await screen.findByTestId('crm-activity-a1-cancelled')).textContent).toContain('Annullata')
  })

  it('keeps a company-hosted meeting (no deal) and its cancelled badge', async () => {
    await show(row({ cancelled: true }, { deal: null }))
    expect(await screen.findByTestId('crm-activity-a1-cancelled')).toBeTruthy()
  })
})

describe('ActivityItem — the byline of a meeting (AC-6.4)', () => {
  it('reads "Scheduled by <name> for <date-time>" for a scheduled meeting', async () => {
    await show(row({ scheduled: true }))
    const byline = (await screen.findByText(/Scheduled by/)).textContent ?? ''
    expect(byline).toMatch(/^Scheduled by Ada Lovelace for /)
    expect(byline).not.toContain(' · 2')
  })

  it('reads "Programmata da <name> per <date-time>" in Italian', async () => {
    locale.current = 'it'
    await show(row({ scheduled: true }))
    expect((await screen.findByText(/Programmata da/)).textContent).toMatch(/^Programmata da Ada Lovelace per /)
  })

  it('keeps today\'s byline for an unscheduled meeting', async () => {
    await show(row({ scheduled: false }))
    const byline = (await screen.findByText(/Ada Lovelace ·/)).textContent ?? ''
    expect(byline).toMatch(/^Ada Lovelace · /)
    expect(screen.queryByText(/Scheduled by/)).toBeNull()
  })

  it('keeps today\'s byline when the server sends no scheduled flag', async () => {
    await show(row({}))
    expect((await screen.findByText(/Ada Lovelace ·/)).textContent).toMatch(/^Ada Lovelace · /)
  })
})

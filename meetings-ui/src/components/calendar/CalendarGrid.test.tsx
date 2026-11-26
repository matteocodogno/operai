/**
 * @vitest-environment jsdom
 *
 * `CalendarGrid` and `CalendarEvent` (specs/20261126-meeting-scheduling T49; AC-8.2, AC-8.3, AC-8.7, design S6):
 * day sections in chronological DOM order, the all-day row, Declined, the Operai mark with its two links, plain
 * Google events that cannot be focused, no control on an empty slot, the current-time rule, and axe on a week.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('shell/session', () => ({ navigateSuite: vi.fn(), apiFetch: vi.fn(), getMeetingsApiBaseUrl: () => '' }))

import { navigateSuite } from 'shell/session'
import type { CalendarEvent, HostInfo } from '../../lib/types'
import { en } from '../../strings'
import CalendarGrid from './CalendarGrid'

afterEach(() => {
  cleanup()
  vi.mocked(navigateSuite).mockClear()
})

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m)
const WEEK = [23, 24, 25, 26, 27, 28, 29].map((d) => at(d, 0))

function ev(id: string, start: Date, end: Date, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return { id, title: id, start: start.toISOString(), end: end.toISOString(), allDay: false, declined: false, operai: null, ...extra }
}
const allDay = (id: string, start: string, end: string, extra: Partial<CalendarEvent> = {}): CalendarEvent =>
  ev(id, at(23, 0), at(23, 0), { allDay: true, start, end, ...extra })

const HOSTS: HostInfo[] = [
  {
    app: 'crm',
    entityType: 'deal',
    labels: {
      en: { app: 'CRM', entity: 'Deal', visibilityHint: '', noticeFailed: '' },
      it: { app: 'CRM', entity: 'Trattativa', visibilityHint: '', noticeFailed: '' },
    },
    offersHostVisible: true,
    recommendedTemplates: [],
  },
]
const openHost = { app: 'crm', entityType: 'deal', entityId: 'd1', state: 'open', title: 'Acme renewal', href: '/crm/deals/d1' } as const

const days = () => screen.getAllByTestId('calendar-day')
const titlesOf = (section: HTMLElement) =>
  within(section)
    .queryAllByTestId('calendar-event')
    .map((li) => li.getAttribute('data-event-id'))
const row = (id: string) => screen.getByText(id, { selector: 'p, a' }).closest('li') as HTMLElement

describe('structure', () => {
  it('is a named, focusable region with one section and h3 per day, and no grid role', () => {
    const { container } = render(<CalendarGrid days={WEEK} events={[]} now={at(25, 12)} />)
    const region = screen.getByRole('region', { name: en.calendar.regionLabel })
    expect(region.getAttribute('tabindex')).toBe('0')
    expect(container.querySelector('[role="grid"], [role="gridcell"], table')).toBeNull()
    expect(days()).toHaveLength(7)
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings[0]).toBe('Monday 23 November 2026')
    expect(headings[6]).toBe('Sunday 29 November 2026')
    for (const section of days()) expect(section.querySelector('h3')).not.toBeNull()
  })

  it('shows one day in the day view', () => {
    render(<CalendarGrid days={[at(26, 0)]} events={[ev('a', at(26, 9), at(26, 10))]} />)
    expect(days()).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 3 }).textContent).toContain('Thursday 26 November 2026')
  })

  it('names each day list by its heading, and renders no list for a day with no events', () => {
    render(<CalendarGrid days={WEEK} events={[ev('a', at(24, 9), at(24, 10))]} />)
    expect(screen.getAllByRole('list')).toHaveLength(1)
    expect(screen.getByRole('list', { name: /Tuesday 24 November 2026/ })).not.toBeNull()
  })

  it('marks the busy period with aria-busy', () => {
    render(<CalendarGrid days={WEEK} events={[]} busy />)
    expect(screen.getByRole('region').getAttribute('aria-busy')).toBe('true')
  })

  it('draws the hour axis 07:00 to 20:00 as decorative text', () => {
    const { container } = render(<CalendarGrid days={WEEK} events={[]} />)
    const hours = [...container.querySelectorAll('[data-hour]')]
    expect(hours.map((h) => h.getAttribute('data-hour'))).toEqual(
      Array.from({ length: 13 }, (_, i) => String(7 + i)),
    )
    expect(hours.every((h) => h.getAttribute('aria-hidden') === 'true')).toBe(true)
    expect(hours[0]!.textContent).toBe('07:00')
  })

  it('widens the axis so that an early or a late event is not outside it', () => {
    const { container } = render(
      <CalendarGrid days={WEEK} events={[ev('early', at(23, 5, 30), at(23, 6)), ev('late', at(24, 21, 30), at(24, 22, 30))]} />,
    )
    const hours = [...container.querySelectorAll('[data-hour]')].map((h) => Number(h.getAttribute('data-hour')))
    expect(hours[0]).toBe(5)
    expect(hours.at(-1)).toBe(22)
  })
})

describe('chronological order (AC-8.2)', () => {
  it('lists each day in time order whatever the order the events arrive in, all-day first', () => {
    render(
      <CalendarGrid
        days={WEEK}
        events={[
          ev('c-afternoon', at(23, 15), at(23, 16)),
          ev('a-morning', at(23, 9), at(23, 10)),
          allDay('all-day', '2026-11-23', '2026-11-24'),
          ev('b-noon', at(23, 12), at(23, 13)),
          ev('tuesday', at(24, 8), at(24, 9)),
        ]}
      />,
    )
    expect(titlesOf(days()[0]!)).toEqual(['all-day', 'a-morning', 'b-noon', 'c-afternoon'])
    expect(titlesOf(days()[1]!)).toEqual(['tuesday'])
  })

  it('keeps the order of the whole document: days in order, events in time order inside each', () => {
    render(
      <CalendarGrid
        days={WEEK}
        events={[ev('thu', at(26, 9), at(26, 10)), ev('mon', at(23, 9), at(23, 10)), ev('thu-early', at(26, 8), at(26, 9))]}
      />,
    )
    const all = screen.getAllByTestId('calendar-event').map((li) => li.getAttribute('data-event-id'))
    expect(all).toEqual(['mon', 'thu-early', 'thu'])
  })

  it('keeps overlapping events in start order, and puts them side by side, not stacked', () => {
    render(
      <CalendarGrid
        days={WEEK}
        events={[ev('second', at(23, 10), at(23, 12)), ev('first', at(23, 9), at(23, 11)), ev('apart', at(23, 14), at(23, 15))]}
      />,
    )
    expect(titlesOf(days()[0]!)).toEqual(['first', 'second', 'apart'])
    expect(row('first').style.gridColumn).toBe('1 / span 1')
    expect(row('second').style.gridColumn).toBe('2 / span 1')
    expect(row('apart').style.gridColumn).toBe('1 / span 2')
  })

  it('shows an event that crosses midnight on both days, with its whole range as text', () => {
    render(<CalendarGrid days={WEEK} events={[ev('night', at(23, 22), at(24, 2))]} />)
    expect(titlesOf(days()[0]!)).toEqual(['night'])
    expect(titlesOf(days()[1]!)).toEqual(['night'])
    expect(within(days()[0]!).getByText('23.11.2026 22:00–24.11.2026 02:00')).not.toBeNull()
  })

  it('shows a several-day all-day event on every day it covers, as "All day"', () => {
    render(<CalendarGrid days={WEEK} events={[allDay('trip', '2026-11-24', '2026-11-26')]} />)
    expect(days().map((d) => titlesOf(d).length)).toEqual([0, 1, 1, 0, 0, 0, 0])
    expect(within(days()[1]!).getByText(en.calendar.allDay)).not.toBeNull()
  })

  it('gives each all-day event of a day its own row', () => {
    render(<CalendarGrid days={WEEK} events={[allDay('one', '2026-11-23', '2026-11-24'), allDay('two', '2026-11-23', '2026-11-24')]} />)
    expect([row('one').style.gridRow, row('two').style.gridRow]).toEqual(['1', '2'])
  })
})

describe('time and size', () => {
  it('writes the time range as in Google, and the title beside it', () => {
    render(<CalendarGrid days={WEEK} events={[ev('standup', at(23, 9, 30), at(23, 10, 15))]} />)
    const li = row('standup')
    expect(within(li).getByText('09:30–10:15')).not.toBeNull()
  })

  it('draws an event shorter than 40 minutes at the 40-minute height', () => {
    render(<CalendarGrid days={WEEK} events={[ev('quick', at(23, 9), at(23, 9, 10)), ev('hour', at(23, 11), at(23, 12))]} />)
    const span = (id: string) => {
      const [start, end] = row(id).style.gridRow.split(' / ').map(Number)
      return end! - start!
    }
    expect(span('quick')).toBe(8)
    expect(span('hour')).toBe(12)
  })

  it('never clips or truncates: no title attribute, no clamp, no hidden overflow, long words wrap', () => {
    const long = 'x'.repeat(300)
    render(<CalendarGrid days={WEEK} events={[ev(long, at(23, 9), at(23, 9, 10))]} />)
    const li = row(long)
    expect(li.textContent).toContain(long)
    expect(li.querySelector('[title]')).toBeNull()
    expect(li.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap/)
    expect(li.className).toContain('break-words')
  })

  it('shows "(No title)" for an event without one', () => {
    render(<CalendarGrid days={WEEK} events={[ev('x', at(23, 9), at(23, 10), { title: '  ' })]} />)
    expect(screen.getByText(en.calendar.untitled)).not.toBeNull()
  })

  it('leaves out an event with unreadable dates instead of failing the page', () => {
    render(<CalendarGrid days={WEEK} events={[{ ...ev('bad', at(23, 9), at(23, 10)), end: 'nope' }, ev('ok', at(23, 9), at(23, 10))]} />)
    expect(screen.getAllByTestId('calendar-event')).toHaveLength(1)
  })
})

describe('today', () => {
  it('says "Today" in text on the current day only, and draws the current-time rule there, hidden from assistive tech', () => {
    render(<CalendarGrid days={WEEK} events={[]} now={at(25, 10, 30)} />)
    const heading = within(days()[2]!).getByRole('heading', { level: 3 })
    expect(heading.textContent).toContain(en.calendar.dayToday)
    expect(heading.getAttribute('aria-current')).toBe('date')
    expect(screen.getAllByText(en.calendar.dayToday)).toHaveLength(1)
    const rules = screen.getAllByTestId('calendar-now')
    expect(rules).toHaveLength(1)
    expect(rules[0]!.getAttribute('aria-hidden')).toBe('true')
    expect(days()[2]!.contains(rules[0]!)).toBe(true)
    // 10:30 is 3 h 30 min after 07:00: 42 slots below the first time row.
    expect(rules[0]!.style.gridRow).toBe(String(2 + 42))
  })

  it('has no current-time rule when now is outside the axis or outside the shown days', () => {
    const { rerender } = render(<CalendarGrid days={WEEK} events={[]} now={at(25, 22)} />)
    expect(screen.queryByTestId('calendar-now')).toBeNull()
    rerender(<CalendarGrid days={WEEK} events={[]} now={at(30, 10)} />)
    expect(screen.queryByTestId('calendar-now')).toBeNull()
    expect(screen.queryByText(en.calendar.dayToday)).toBeNull()
  })
})

describe('declined (AC-8.2)', () => {
  it('marks a declined event with the "Declined" status badge: text and glyph, no strikethrough', () => {
    render(<CalendarGrid days={WEEK} events={[ev('skipped', at(23, 9), at(23, 10), { declined: true }), ev('kept', at(23, 11), at(23, 12))]} />)
    const badge = within(row('skipped')).getByText(en.calendar.event.declined).closest('.badge')!
    expect(badge.className).toContain('badge-danger')
    expect(badge.querySelector('[aria-hidden="true"] svg')).not.toBeNull()
    expect(row('skipped').outerHTML).not.toMatch(/line-through/)
    expect(within(row('kept')).queryByText(en.calendar.event.declined)).toBeNull()
  })
})

describe('Operai meetings and ordinary events (AC-8.3, AC-8.7)', () => {
  const operaiEvent = ev('Acme kickoff', at(23, 9), at(23, 10), { operai: { meetingId: 'm 1', host: openHost } })

  it('marks an Operai meeting, links its title to the meeting and shows the host as a second link', () => {
    render(<CalendarGrid days={WEEK} events={[operaiEvent]} hosts={HOSTS} />)
    const li = row('Acme kickoff')
    expect(within(li).getByText(en.calendar.operaiMeeting).closest('.badge')!.querySelector('svg')).not.toBeNull()
    expect(li.className).toContain('border-l-acc')
    const [title, host] = within(li).getAllByRole('link')
    expect(title!.textContent).toBe('Acme kickoff')
    expect(title!.getAttribute('href')).toBe('/my-meetings/m/m%201')
    expect(host!.textContent).toBe('Deal · Acme renewal')
    expect(host!.getAttribute('href')).toBe('/crm/deals/d1')
  })

  it('opens the meeting and the host through the shell router', () => {
    render(<CalendarGrid days={WEEK} events={[operaiEvent]} hosts={HOSTS} />)
    const [title, host] = within(row('Acme kickoff')).getAllByRole('link')
    fireEvent.click(title!)
    fireEvent.click(host!)
    expect(vi.mocked(navigateSuite).mock.calls).toEqual([['/my-meetings/m/m%201'], ['/crm/deals/d1']])
  })

  it('shows the host line as plain text when the host is closed or unavailable, and not at all when it is gone or absent', () => {
    const closed = { ...openHost, state: 'closed', title: null, href: null } as const
    render(
      <CalendarGrid
        days={WEEK}
        events={[
          ev('closed', at(23, 9), at(23, 10), { operai: { meetingId: 'm2', host: closed } }),
          ev('gone', at(23, 11), at(23, 12), { operai: { meetingId: 'm3', host: { ...closed, state: 'missing' } } }),
          ev('standalone', at(23, 13), at(23, 14), { operai: { meetingId: 'm4', host: null } }),
        ]}
        hosts={HOSTS}
      />,
    )
    expect(within(row('closed')).getAllByRole('link')).toHaveLength(1)
    expect(within(row('closed')).getByText('CRM · deal')).not.toBeNull()
    expect(within(row('gone')).getAllByRole('link')).toHaveLength(1)
    expect(row('gone').textContent).not.toContain('CRM')
    expect(within(row('standalone')).getAllByRole('link')).toHaveLength(1)
    expect(within(row('standalone')).getByText(en.calendar.operaiMeeting)).not.toBeNull()
  })

  it('degrades the host words to the raw ids when the registry is not known', () => {
    render(<CalendarGrid days={WEEK} events={[operaiEvent]} hosts={null} />)
    expect(within(row('Acme kickoff')).getByText('deal · Acme renewal')).not.toBeNull()
  })

  it('shows an ordinary Google event as plain text: no mark, no link, not focusable', () => {
    render(<CalendarGrid days={WEEK} events={[ev('Dentist', at(23, 9), at(23, 10))]} />)
    const li = row('Dentist')
    expect(li.querySelector('a, button, input, [tabindex]')).toBeNull()
    expect(li.getAttribute('data-operai')).toBeNull()
    expect(within(li).queryByText(en.calendar.operaiMeeting)).toBeNull()
    expect(li.className).not.toContain('border-l-acc')
  })

  it('has no button, link or other control on an empty slot or an empty week, and nothing to click or drag', () => {
    const { container, rerender } = render(<CalendarGrid days={WEEK} events={[]} now={at(25, 10)} />)
    const controls = 'a, button, input, select, textarea, [tabindex], [draggable="true"], [role="button"], [role="link"], [onclick]'
    expect([...container.querySelectorAll(controls)]).toEqual([screen.getByRole('region')])
    rerender(<CalendarGrid days={WEEK} events={[ev('Dentist', at(23, 9), at(23, 10))]} now={at(25, 10)} />)
    expect([...container.querySelectorAll(controls)]).toEqual([screen.getByRole('region')])
  })

  it('makes only the links of Operai meetings tabbable, in chronological order', () => {
    render(
      <CalendarGrid
        days={WEEK}
        events={[
          ev('plain', at(23, 8), at(23, 9)),
          { ...operaiEvent, start: at(24, 9).toISOString(), end: at(24, 10).toISOString() },
          ev('plain 2', at(25, 8), at(25, 9)),
        ]}
        hosts={HOSTS}
      />,
    )
    const links = screen.getAllByRole('link').map((a) => a.textContent)
    expect(links).toEqual(['Acme kickoff', 'Deal · Acme renewal'])
  })
})

describe('accessibility', () => {
  it('has no axe violation on a week with all-day, overlapping, declined, Operai and late events', async () => {
    const { container } = render(
      <div>
        <h2>{en.calendar.heading}</h2>
        <CalendarGrid
          days={WEEK}
          hosts={HOSTS}
          now={at(25, 10)}
          events={[
            allDay('Holiday', '2026-11-26', '2026-11-27'),
            ev('Standup', at(23, 9), at(23, 9, 15)),
            ev('Review', at(23, 9, 10), at(23, 10), { declined: true }),
            ev('Acme kickoff', at(25, 14), at(25, 15), { operai: { meetingId: 'm1', host: openHost } }),
            ev('Late call', at(26, 21, 30), at(26, 23)),
            ev('Early run', at(27, 5, 30), at(27, 6, 30)),
          ]}
        />
      </div>,
    )
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })

  it('has no axe violation on an empty week', async () => {
    const { container } = render(<CalendarGrid days={WEEK} events={[]} now={at(25, 10)} />)
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((v) => v.id)).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import type { CalendarEvent } from '../../lib/types'
import { hourWindow, normalise, piecesForDay, placeDay } from './layout'

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m)

function ev(id: string, start: Date, end: Date, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    title: id,
    start: start.toISOString(),
    end: end.toISOString(),
    allDay: false,
    declined: false,
    operai: null,
    ...extra,
  }
}

const day = (events: CalendarEvent[], d = 23) => piecesForDay(at(d, 0), normalise(events))

describe('normalise', () => {
  it('leaves out an event whose dates cannot be read, and keeps the rest in order', () => {
    const bad = { ...ev('bad', at(23, 9), at(23, 10)), start: 'not a date' }
    expect(normalise([bad, ev('a', at(23, 9), at(23, 10))]).map((n) => n.event.id)).toEqual(['a'])
  })

  it('reads an end before the start as an empty duration', () => {
    const [n] = normalise([ev('a', at(23, 10), at(23, 9))])
    expect(n!.to.getTime()).toBe(n!.from.getTime())
  })

  it('reads all-day dates as local days with an exclusive end', () => {
    const [n] = normalise([ev('a', at(23, 0), at(23, 0), { allDay: true, start: '2026-11-23', end: '2026-11-25' })])
    expect(n!.from).toEqual(at(23, 0))
    expect(n!.to).toEqual(at(25, 0))
  })

  it('reads an all-day event with no usable end as one day', () => {
    const [n] = normalise([ev('a', at(23, 0), at(23, 0), { allDay: true, start: '2026-11-23', end: '2026-11-23' })])
    expect(n!.to).toEqual(at(24, 0))
  })
})

describe('piecesForDay', () => {
  it('sorts by start, a longer event first on a tie, and keeps input order beyond that', () => {
    const d = day([
      ev('late', at(23, 15), at(23, 16)),
      ev('short', at(23, 9), at(23, 10)),
      ev('long', at(23, 9), at(23, 12)),
      ev('twin', at(23, 9), at(23, 10)),
    ])
    expect(d.timed.map((p) => p.event.id)).toEqual(['long', 'short', 'twin', 'late'])
  })

  it('clips an event that crosses midnight to each day, and keeps the whole range for its text', () => {
    const events = [ev('night', at(23, 22), at(24, 2))]
    const first = day(events, 23).timed[0]!
    const second = day(events, 24).timed[0]!
    expect([first.startMin, first.endMin]).toEqual([22 * 60, 1440])
    expect([second.startMin, second.endMin]).toEqual([0, 2 * 60])
    expect(first.from).toEqual(at(23, 22))
    expect(second.to).toEqual(at(24, 2))
  })

  it('does not show an event that ends exactly at midnight on the next day', () => {
    expect(day([ev('e', at(23, 22), at(24, 0))], 24).timed).toEqual([])
  })

  it('shows an empty event on its day', () => {
    expect(day([ev('z', at(23, 9), at(23, 9))]).timed).toHaveLength(1)
  })

  it('puts all-day events apart, on every day they cover', () => {
    const e = ev('trip', at(23, 0), at(23, 0), { allDay: true, start: '2026-11-23', end: '2026-11-25' })
    expect(day([e], 23).allDay).toHaveLength(1)
    expect(day([e], 24).allDay).toHaveLength(1)
    expect(day([e], 25).allDay).toHaveLength(0)
    expect(day([e], 23).timed).toHaveLength(0)
  })

  it('draws a short event at least 40 minutes tall, never past midnight', () => {
    expect(day([ev('a', at(23, 9), at(23, 9, 15))]).timed[0]!.drawnEndMin).toBe(9 * 60 + 40)
    expect(day([ev('b', at(23, 23, 50), at(23, 23, 55))]).timed[0]!.drawnEndMin).toBe(1440)
  })
})

describe('hourWindow', () => {
  it('is 07:00 to 20:00 with nothing outside it', () => {
    expect(hourWindow([day([ev('a', at(23, 9), at(23, 10))])])).toEqual({ startHour: 7, endHour: 20 })
  })

  it('widens to whole hours to contain an early and a late event, and the minimum height of a last one', () => {
    const w = hourWindow([day([ev('a', at(23, 5, 30), at(23, 6)), ev('b', at(23, 21, 30), at(23, 22, 10))])])
    expect(w).toEqual({ startHour: 5, endHour: 23 })
    expect(hourWindow([day([ev('c', at(23, 19, 50), at(23, 20))])]).endHour).toBe(21)
  })

  it('reaches midnight for an event that runs past it', () => {
    expect(hourWindow([day([ev('n', at(23, 22), at(24, 2))])]).endHour).toBe(24)
  })
})

describe('placeDay', () => {
  const place = (events: CalendarEvent[]) => placeDay(day(events).timed, 7)

  it('gives events that do not overlap the whole width', () => {
    const { placed, lanes } = place([ev('a', at(23, 9), at(23, 10)), ev('b', at(23, 11), at(23, 12))])
    expect(lanes).toBe(1)
    expect(placed.map((p) => [p.lane, p.span])).toEqual([[0, 1], [0, 1]])
  })

  it('puts overlapping events side by side', () => {
    const { placed, lanes } = place([ev('a', at(23, 9), at(23, 11)), ev('b', at(23, 10), at(23, 12))])
    expect(lanes).toBe(2)
    expect(placed.map((p) => p.lane)).toEqual([0, 1])
  })

  it('treats two short events close together as overlapping, because both are drawn 40 minutes tall', () => {
    const { lanes } = place([ev('a', at(23, 9), at(23, 9, 10)), ev('b', at(23, 9, 20), at(23, 9, 30))])
    expect(lanes).toBe(2)
  })

  it('does not overlap an event that starts when the previous one ends', () => {
    expect(place([ev('a', at(23, 9), at(23, 10)), ev('b', at(23, 10), at(23, 11))]).lanes).toBe(1)
  })

  it('reuses a free lane, and lets an event take the lanes beside it that are free', () => {
    // a 9-12 | b 9-10 (lane 1) | c 10-11 (lane 1 again) | d 9:30-9:45 is third lane while a and b run
    const { placed, lanes } = place([
      ev('a', at(23, 9), at(23, 12)),
      ev('b', at(23, 9), at(23, 10)),
      ev('c', at(23, 11), at(23, 12)),
      ev('d', at(23, 9, 30), at(23, 10, 30)),
    ])
    const byId = Object.fromEntries(placed.map((p) => [p.piece.event.id, p]))
    expect(lanes).toBe(3)
    expect(byId['a']!.lane).toBe(0)
    expect(byId['c']!.lane).toBe(1)
    // c has nothing to its right while it runs: it takes the free lane.
    expect(byId['c']!.span).toBe(2)
    expect(byId['a']!.span).toBe(1)
  })

  it('keeps chronological order, and an event never starts above the one before it', () => {
    const { placed } = place([ev('b', at(23, 10), at(23, 11)), ev('a', at(23, 9), at(23, 10, 30))])
    expect(placed.map((p) => p.piece.event.id)).toEqual(['a', 'b'])
    expect(placed[0]!.row).toBeLessThan(placed[1]!.row)
  })

  it('measures rows in 5-minute slots from the first hour, at least 8 (40 minutes) tall', () => {
    const { placed } = place([ev('a', at(23, 9), at(23, 9, 15))])
    expect(placed[0]!.row).toBe((9 - 7) * 12)
    expect(placed[0]!.rowEnd - placed[0]!.row).toBe(8)
  })
})

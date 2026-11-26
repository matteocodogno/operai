/**
 * The shared time axis (design.md #26, #27; AC-8.4): 07:00 to 20:00, widened to contain the chosen slot, also across
 * midnight. Times are the viewer's local time, so the zone is pinned (Europe/Rome: DST ends 2026-10-25, starts 2026-03-29).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { axisHours, axisSegment, timeAxis } from './timeAxis'

const previousTz = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'Europe/Rome'
  // fail loudly (not with a wrong expectation) if this runtime ignores a TZ set at run time
  expect(new Date(2026, 6, 1, 12).getTimezoneOffset()).toBe(-120)
  expect(new Date(2026, 0, 1, 12).getTimezoneOffset()).toBe(-60)
})
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ
  else process.env.TZ = previousTz
})

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m)

describe('timeAxis', () => {
  it('is 07:00 to 20:00 of the day when there is no slot or the slot is inside it', () => {
    expect(timeAxis(at(27, 12))).toEqual({ from: at(27, 7), to: at(27, 20) })
    expect(timeAxis(at(27, 12), { start: at(27, 10), end: at(27, 11) })).toEqual({ from: at(27, 7), to: at(27, 20) })
  })

  it('accepts ISO instants and a date-only day (a local day, not UTC midnight)', () => {
    expect(timeAxis('2026-11-27')).toEqual({ from: at(27, 7), to: at(27, 20) })
    expect(timeAxis(at(27, 12).toISOString(), { start: at(27, 8).toISOString(), end: at(27, 9).toISOString() })).toEqual({
      from: at(27, 7),
      to: at(27, 20),
    })
  })

  it('widens to the end of a slot at 21:30 to 23:00', () => {
    expect(timeAxis(at(27, 21, 30), { start: at(27, 21, 30), end: at(27, 23) })).toEqual({ from: at(27, 7), to: at(27, 23) })
  })

  it('widens to the whole hour above a slot that ends past the hour', () => {
    expect(timeAxis(at(27, 19), { start: at(27, 19), end: at(27, 20, 15) }).to).toEqual(at(27, 21))
  })

  it('widens to the start of an early slot, to the whole hour below', () => {
    expect(timeAxis(at(27, 6, 30), { start: at(27, 6, 30), end: at(27, 7, 30) }).from).toEqual(at(27, 6))
  })

  it('runs past midnight for a slot that crosses it, so both sides show', () => {
    const axis = timeAxis(at(27, 23), { start: at(27, 23), end: at(28, 1) })
    expect(axis).toEqual({ from: at(27, 7), to: at(28, 1) })
    expect(axis.to.getDate()).toBe(28)
  })

  it('tolerates a slot given end first', () => {
    expect(timeAxis(at(27, 21), { start: at(27, 23), end: at(27, 21) }).to).toEqual(at(27, 23))
  })

  it('stays on local hours on the DST change days', () => {
    // 2026-10-25: 03:00 happens twice; the window is still 07:00 to 20:00 local (13 h + the extra hour).
    const fall = timeAxis(new Date(2026, 9, 25, 12))
    expect(fall).toEqual({ from: new Date(2026, 9, 25, 7), to: new Date(2026, 9, 25, 20) })
    const spring = timeAxis(new Date(2026, 2, 29, 12), { start: new Date(2026, 2, 29, 22), end: new Date(2026, 2, 29, 23) })
    expect(spring.to).toEqual(new Date(2026, 2, 29, 23))
  })

  it('throws a TypeError on an invalid value', () => {
    expect(() => timeAxis('nope')).toThrow(TypeError)
    expect(() => timeAxis(at(27, 12), { start: 'nope', end: at(27, 13) })).toThrow(TypeError)
  })
})

describe('axisSegment', () => {
  const axis = timeAxis(at(27, 12)) // 07:00 to 20:00 = 13 h

  it('places an interval as percentages of the axis', () => {
    const segment = axisSegment(axis, { start: at(27, 10), end: at(27, 11, 30) })!
    expect(segment.left).toBeCloseTo((3 / 13) * 100, 6)
    expect(segment.width).toBeCloseTo((1.5 / 13) * 100, 6)
  })

  it('clips an interval that overhangs the window', () => {
    expect(axisSegment(axis, { start: at(27, 5), end: at(27, 8) })).toEqual({ left: 0, width: (1 / 13) * 100 })
    const right = axisSegment(axis, { start: at(27, 19), end: at(27, 23) })!
    expect(right.left + right.width).toBeCloseTo(100, 6)
  })

  it('has no segment for an interval wholly outside the window, or an empty or reversed one', () => {
    expect(axisSegment(axis, { start: at(27, 1), end: at(27, 6) })).toBeNull()
    expect(axisSegment(axis, { start: at(27, 20), end: at(27, 22) })).toBeNull()
    expect(axisSegment(axis, { start: at(27, 10), end: at(27, 10) })).toBeNull()
    expect(axisSegment(axis, { start: at(27, 11), end: at(27, 10) })).toBeNull()
  })

  it('places the part of an interval after midnight on a widened axis', () => {
    const wide = timeAxis(at(27, 23), { start: at(27, 23), end: at(28, 1) }) // 18 h
    const segment = axisSegment(wide, { start: at(27, 23, 30), end: at(28, 0, 30) })!
    expect(segment.left).toBeCloseTo((16.5 / 18) * 100, 6)
    expect(segment.width).toBeCloseTo((1 / 18) * 100, 6)
  })
})

describe('axisHours', () => {
  it('lists the whole hours from the first to the last, inclusive', () => {
    const hours = axisHours(timeAxis(at(27, 12)))
    expect(hours).toHaveLength(14)
    expect(hours[0]).toEqual(at(27, 7))
    expect(hours.at(-1)).toEqual(at(27, 20))
  })

  it('continues across midnight', () => {
    const hours = axisHours(timeAxis(at(27, 23), { start: at(27, 23), end: at(28, 1) }))
    expect(hours.at(-1)).toEqual(at(28, 1))
    expect(hours).toHaveLength(19)
  })
})

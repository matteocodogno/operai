/**
 * @vitest-environment jsdom
 *
 * `AvailabilityStrip` (design.md #26; AC-8.4, AC-8.5): decorative and `aria-hidden`, one segment per busy interval,
 * the chosen slot outlined, token colours only, and nothing but start/end accepted for an interval.
 */
import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import AvailabilityStrip from './AvailabilityStrip'

const previousTz = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'Europe/Rome'
  expect(new Date(2026, 6, 1, 12).getTimezoneOffset()).toBe(-120)
})
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ
  else process.env.TZ = previousTz
})
afterEach(cleanup)

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).toISOString()

describe('AvailabilityStrip', () => {
  it('is aria-hidden, exposes nothing to assistive technology and holds no text', () => {
    const { container } = render(
      <AvailabilityStrip day={at(27, 12)} busy={[{ start: at(27, 10), end: at(27, 11) }]} slot={{ start: at(27, 9), end: at(27, 10) }} />,
    )
    const strip = container.firstElementChild!
    expect(strip.getAttribute('aria-hidden')).toBe('true')
    expect(strip.textContent).toBe('')
    expect(container.querySelectorAll('button, a, input, [tabindex], [role]')).toHaveLength(0)
  })

  it('draws one segment per busy interval, positioned on the 07:00 to 20:00 axis', () => {
    const { container } = render(
      <AvailabilityStrip
        day={at(27, 12)}
        busy={[
          { start: at(27, 8), end: at(27, 9) },
          { start: at(27, 10), end: at(27, 11, 30) },
          { start: at(27, 15), end: at(27, 16) },
        ]}
      />,
    )
    const segments = container.querySelectorAll<HTMLElement>('[data-segment="busy"]')
    expect(segments).toHaveLength(3)
    expect(parseFloat(segments[1]!.style.left)).toBeCloseTo((3 / 13) * 100, 3)
    expect(parseFloat(segments[1]!.style.width)).toBeCloseTo((1.5 / 13) * 100, 3)
    expect(container.querySelector('[data-segment="slot"]')).toBeNull()
  })

  it('draws no segment for a free person and none for an interval outside the window', () => {
    expect(render(<AvailabilityStrip day={at(27, 12)} busy={[]} />).container.querySelectorAll('[data-segment]')).toHaveLength(0)
    cleanup()
    const { container } = render(<AvailabilityStrip day={at(27, 12)} busy={[{ start: at(27, 1), end: at(27, 5) }]} />)
    expect(container.querySelectorAll('[data-segment]')).toHaveLength(0)
  })

  it('outlines the chosen slot, apart from the busy fill', () => {
    const { container } = render(
      <AvailabilityStrip day={at(27, 12)} busy={[{ start: at(27, 10), end: at(27, 11) }]} slot={{ start: at(27, 10, 30), end: at(27, 11, 30) }} />,
    )
    const slot = container.querySelector<HTMLElement>('[data-segment="slot"]')!
    expect(slot.className).toContain('border-2')
    expect(container.querySelector('[data-segment="busy"]')!.className).not.toContain('border-2')
    expect(parseFloat(slot.style.left)).toBeCloseTo((3.5 / 13) * 100, 3)
  })

  it('widens to contain a late slot and shows the part after midnight', () => {
    const { container } = render(
      <AvailabilityStrip
        day={at(27, 22)}
        busy={[{ start: at(28, 0, 30), end: at(28, 1) }]}
        slot={{ start: at(27, 23), end: at(28, 1) }}
      />,
    )
    const busy = container.querySelector<HTMLElement>('[data-segment="busy"]')!
    const slot = container.querySelector<HTMLElement>('[data-segment="slot"]')!
    // axis 07:00 to 01:00 = 18 h: the slot ends flush with the right edge
    expect(parseFloat(slot.style.left) + parseFloat(slot.style.width)).toBeCloseTo(100, 3)
    expect(parseFloat(busy.style.left)).toBeCloseTo((17.5 / 18) * 100, 3)
  })

  it('uses token colours only, never a colour value', () => {
    const { container } = render(
      <AvailabilityStrip day={at(27, 12)} busy={[{ start: at(27, 10), end: at(27, 11) }]} slot={{ start: at(27, 10), end: at(27, 11) }} />,
    )
    const markup = container.innerHTML
    expect(markup).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|var\(--/i)
    for (const el of container.querySelectorAll<HTMLElement>('[style]')) {
      expect(el.getAttribute('style')).not.toMatch(/color|background/i)
    }
  })

  it('accepts nothing but start and end for an interval (a type-level guarantee)', () => {
    const withDetail = [{ start: at(27, 10), end: at(27, 11) }]
    render(
      <AvailabilityStrip
        day={at(27, 12)}
        busy={[
          // @ts-expect-error a title (or any other detail) is not part of a busy interval
          { start: at(27, 10), end: at(27, 11), title: 'Salary review' },
        ]}
      />,
    )
    // whatever else an object carries, nothing but its range reaches the DOM
    const { container } = render(<AvailabilityStrip day={at(27, 12)} busy={withDetail} />)
    expect(container.textContent).toBe('')
    expect(container.innerHTML).not.toContain('Salary')
    cleanup()
    expect(document.body.innerHTML).not.toContain('Salary')
  })

  it('passes a class name through', () => {
    const { container } = render(<AvailabilityStrip day={at(27, 12)} busy={[]} className="mt-1" />)
    expect(container.firstElementChild!.className).toContain('mt-1')
  })
})

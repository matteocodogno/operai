/**
 * @vitest-environment jsdom
 *
 * `ScheduledBadge` (design.md Conventions, component #29): the one mark of a meeting that has a calendar event.
 * A flag, not a status: it is a `Badge` with the `calendar` glyph and the word, never colour alone.
 */
import { Icon } from '@operai/ui'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { en, it as italian } from '../../strings'
import ScheduledBadge from './ScheduledBadge'

afterEach(cleanup)

describe('ScheduledBadge', () => {
  it('renders the label as text, so the mark is never colour alone', () => {
    render(<ScheduledBadge />)
    expect(screen.getByText(en.meeting.scheduled)).not.toBeNull()
  })

  it('renders the calendar glyph, decorative, before the label', () => {
    const { container } = render(<ScheduledBadge />)
    const badge = container.querySelector('.badge')!
    const glyph = badge.firstElementChild!
    expect(glyph.getAttribute('aria-hidden')).toBe('true')
    // The glyph is the library's own `calendar` icon: same markup as rendering it directly.
    const reference = render(<Icon name="calendar" />).container.querySelector('svg')!
    expect(glyph.querySelector('svg')?.innerHTML).toBe(reference.innerHTML)
    expect(badge.lastElementChild?.textContent).toBe(en.meeting.scheduled)
  })

  it('is a plain badge, not a status: it carries no status role and no hidden prefix', () => {
    const { container } = render(<ScheduledBadge />)
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.textContent).toBe(en.meeting.scheduled)
  })

  it('passes a class name through to its element (lists place it under the date)', () => {
    const { container } = render(<ScheduledBadge className="mt-1" />)
    expect(container.querySelector('.badge')?.className).toContain('mt-1')
  })

  it('has a label in both languages, and the Italian is a translation', () => {
    expect(italian.meeting.scheduled.trim()).not.toBe('')
    expect(italian.meeting.scheduled).not.toBe(en.meeting.scheduled)
  })
})

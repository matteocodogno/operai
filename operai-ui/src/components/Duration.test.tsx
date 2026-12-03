import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { formatDuration } from '../lib/format'
import { Duration } from './Duration'

afterEach(cleanup)

describe('Duration', () => {
  it('shows the short form to the eye and gives the spoken form to assistive technology', () => {
    const { container } = render(<Duration minutes={150} />)
    const root = container.firstElementChild as HTMLElement
    expect(root).toHaveClass('duration')
    const [shown, spoken] = Array.from(root.children) as HTMLElement[]
    expect(shown).toHaveAttribute('aria-hidden', 'true')
    expect(shown).toHaveTextContent(formatDuration(150 * 60_000, { style: 'short' }))
    expect(spoken).toHaveClass('visually-hidden')
    expect(spoken).toHaveTextContent(formatDuration(150 * 60_000, { style: 'spoken' }))
  })

  it('keeps a caller class beside its own', () => {
    const { container } = render(<Duration minutes={30} className="text-sm" />)
    expect(container.firstElementChild).toHaveClass('duration', 'text-sm')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, render } from '@testing-library/react'
import type { DndContextProps } from '@dnd-kit/core'
import { Board, canAutoScroll } from './Board'
import type { BoardLane } from './Board'

/**
 * What `Board` hands to dnd-kit's `DndContext`: the wiring a jsdom drag cannot show (there is no layout to scroll and the
 * activator of a keyboard drag is not reachable without a draggable card). The real context still runs underneath.
 */
const seen = vi.hoisted(() => ({ props: null as unknown as Record<string, unknown> }))
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const real = await importOriginal<typeof import('@dnd-kit/core')>()
  return {
    ...real,
    DndContext: (props: DndContextProps) => {
      seen.props = props as unknown as Record<string, unknown>
      return createElement(real.DndContext, props)
    },
  }
})

type Lane = 'todo' | 'doing'
type Item = { id: string; lane: Lane }
const LANES: BoardLane<Lane>[] = [
  { id: 'todo', title: 'To do', label: 'To do cards', empty: 'None' },
  { id: 'doing', title: 'Doing', label: 'Doing cards', empty: 'None' },
]
const COPY = {
  label: 'Board',
  dragInstructions: 'Space',
  picked: () => '',
  over: () => '',
  dropped: () => '',
  cancelled: () => '',
}
const draw = (onMove?: (item: Item, lane: Lane, source: 'pointer' | 'keyboard') => void) =>
  render(
    <Board<Item, Lane>
      lanes={LANES}
      items={[{ id: 'a', lane: 'todo' }]}
      idOf={(item) => item.id}
      laneOf={(item) => item.lane}
      titleOf={(item) => item.id}
      renderCard={(item) => <span>{item.id}</span>}
      onMove={onMove}
      copy={COPY}
    />,
  )
const dropOn = (activatorEvent: Event | null) =>
  (seen.props.onDragEnd as (event: unknown) => void)({
    active: { id: 'a' },
    over: { id: 'doing' },
    activatorEvent,
  })

afterEach(cleanup)

describe('Board hands dnd-kit its wiring', () => {
  it('lets the context scroll everything but a list of cards (AC-6.11): the very function the board exports', () => {
    draw()
    const autoScroll = seen.props.autoScroll as { canScroll: (element: Element) => boolean }
    expect(autoScroll.canScroll).toBe(canAutoScroll)
  })

  it('a drop on a board with no onMove changes nothing and throws nothing', () => {
    draw(undefined)
    expect(() => dropOn(null)).not.toThrow()
  })

  it('a drop reports the item, the lane and how it was dropped', () => {
    const onMove = vi.fn()
    draw(onMove)
    dropOn(new KeyboardEvent('keydown', { code: 'Space' }))
    dropOn(null)
    expect(onMove.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      [{ id: 'a', lane: 'todo' }, 'doing', 'keyboard'],
      [{ id: 'a', lane: 'todo' }, 'doing', 'pointer'],
    ])
  })
})

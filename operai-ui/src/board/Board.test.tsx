import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Board, canAutoScroll, moveSource } from './Board'
import type { BoardLane } from './Board'
import { stubLayoutForBoard } from './jsdomLayout'

type Lane = 'todo' | 'doing' | 'done'
type Item = { id: string; title: string; lane: Lane; locked?: boolean }

const LANES: BoardLane<Lane>[] = [
  { id: 'todo', title: 'To do', label: 'To do cards', empty: 'Nothing to do', count: 2 },
  { id: 'doing', title: 'Doing', label: 'Doing cards', empty: 'Nothing in progress' },
  {
    id: 'done',
    title: 'Done',
    label: 'Done cards',
    empty: 'Nothing done',
    footer: <button type="button">Older</button>,
  },
]
const ITEMS: Item[] = [
  { id: 'a', title: 'Write the brief', lane: 'todo' },
  { id: 'b', title: 'Book the room', lane: 'todo', locked: true },
]
const COPY = {
  label: 'Work board',
  dragInstructions: 'Space to pick up',
  picked: (item: string, lane: string) => `Picked ${item} in ${lane}`,
  over: (item: string, lane: string) => `${item} over ${lane}`,
  dropped: (item: string, lane: string) => `Dropped ${item} in ${lane}`,
  cancelled: (item: string) => `${item} not moved`,
}

const press = async (target: Element, code: string) => {
  await act(async () => {
    fireEvent.keyDown(target, { code, key: code === 'Space' ? ' ' : code })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const setup = (props: Partial<Parameters<typeof Board<Item, Lane>>[0]> = {}) => {
  const onMove = vi.fn()
  const onOpen = vi.fn()
  render(
    <Board<Item, Lane>
      lanes={LANES}
      items={ITEMS}
      idOf={(item) => item.id}
      laneOf={(item) => item.lane}
      titleOf={(item) => item.title}
      renderCard={(item) => <span>{item.title}</span>}
      canDrag={(item) => !item.locked}
      onMove={onMove}
      onOpen={onOpen}
      copy={COPY}
      testId="board"
      laneTestId={(lane) => `lane-${lane}`}
      cardTestId={(item) => `card-${item.id}`}
      {...props}
    />,
  )
  return { onMove, onOpen }
}

let restore: () => void
beforeEach(() => {
  restore = stubLayoutForBoard()
})
afterEach(() => {
  restore()
  cleanup()
})

describe('Board', () => {
  it('draws one named lane per lane, its cards, its count, its footer, and the empty text of an empty lane', () => {
    setup()
    expect(screen.getByRole('region', { name: 'Work board' })).not.toBeNull()
    const todo = screen.getByRole('region', { name: 'To do cards' })
    expect(within(todo).getAllByRole('listitem')).toHaveLength(2)
    expect(within(todo).getByText('2')).not.toBeNull()
    expect(within(screen.getByTestId('lane-doing')).getByText('Nothing in progress')).not.toBeNull()
    expect(within(screen.getByTestId('lane-done')).getByRole('button', { name: 'Older' })).not.toBeNull()
  })

  it('opens a card on click and on Enter', async () => {
    const { onOpen } = setup()
    fireEvent.click(screen.getByTestId('card-a'))
    expect(onOpen).toHaveBeenCalledWith(ITEMS[0])
    fireEvent.keyDown(screen.getByTestId('card-b'), { key: 'Enter', code: 'Enter' })
    expect(onOpen).toHaveBeenLastCalledWith(ITEMS[1])
  })

  it('moves a card one lane with Space, an arrow and Space, and reports the move', async () => {
    const { onMove } = setup()
    const card = screen.getByTestId('card-a')
    card.focus()
    await press(card, 'Space')
    await press(card, 'ArrowRight')
    await press(card, 'Space')
    expect(onMove).toHaveBeenCalledExactlyOnceWith(ITEMS[0], 'doing', 'keyboard')
  })

  it('a card that cannot be dragged is not picked up, and Space opens it', async () => {
    const { onMove, onOpen } = setup()
    const card = screen.getByTestId('card-b')
    card.focus()
    await press(card, 'Space')
    await press(card, 'ArrowRight')
    expect(onMove).not.toHaveBeenCalled()
    expect(onOpen).toHaveBeenCalledWith(ITEMS[1])
  })

  it('a lane that refuses the card is skipped: the drop there moves nothing', async () => {
    const { onMove } = setup({ canDrop: (_, lane) => lane !== 'doing' })
    const card = screen.getByTestId('card-a')
    card.focus()
    await press(card, 'Space')
    expect(screen.getByTestId('lane-doing').getAttribute('data-drop')).toBe('refuses')
    await press(card, 'ArrowRight')
    await press(card, 'Space')
    expect(onMove).not.toHaveBeenCalledWith(ITEMS[0], 'doing')
  })

  it('a card dragged with the pointer is reported with the source "pointer"', async () => {
    const { onMove } = setup()
    // jsdom has no PointerEvent: dnd-kit's PointerSensor reads clientX/Y, button and isPrimary off the event.
    const pointer = (type: string, x: number, y: number) =>
      Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }), {
        isPrimary: true,
      })
    const card = screen.getByTestId('card-a')
    // stubLayoutForBoard places the drag overlay over the focused card, as a browser places it over the dragged one.
    card.focus()
    await act(async () => {
      card.dispatchEvent(pointer('pointerdown', 20, 110))
    })
    await act(async () => {
      document.dispatchEvent(pointer('pointermove', 330, 120))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    // The move that crosses the 8 px activates the drag; the next one moves it.
    await act(async () => {
      document.dispatchEvent(pointer('pointermove', 335, 125))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => {
      document.dispatchEvent(pointer('pointerup', 335, 125))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(onMove).toHaveBeenCalledExactlyOnceWith(ITEMS[0], 'doing', 'pointer')
  })

  it('a static card is drawn by the app (a link), with the card surface class', () => {
    setup({
      onMove: undefined,
      staticCard: (item, { className, children, testId }) => (
        <a href={`/items/${item.id}`} className={className} data-testid={testId}>
          {children}
        </a>
      ),
    })
    const link = screen.getByTestId('card-a')
    expect(link.tagName).toBe('A')
    expect(link.className).toContain('board-card')
  })
})

describe('moveSource', () => {
  it('maps a keyboard event to "keyboard", a mouse (and so pointer) event and null to "pointer"', () => {
    expect(moveSource(new KeyboardEvent('keydown', { code: 'Space' }))).toBe('keyboard')
    expect(moveSource(new MouseEvent('pointerdown'))).toBe('pointer')
    expect(moveSource(null)).toBe('pointer')
  })

  it('answers "pointer" without a KeyboardEvent in the environment (a server render, a bare worker) instead of throwing', () => {
    vi.stubGlobal('KeyboardEvent', undefined)
    try {
      expect(typeof KeyboardEvent).toBe('undefined')
      expect(moveSource(new Event('keydown'))).toBe('pointer')
      expect(moveSource(null)).toBe('pointer')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a bounded board (AC-6.9 to AC-6.11)', () => {
  const root = () => screen.getByTestId('board')

  it('the root class is exactly "board" without bounded and "board board-bounded" with it', () => {
    setup()
    expect(root().className).toBe('board')
    cleanup()
    setup({ bounded: true })
    expect(root().className).toBe('board board-bounded')
    cleanup()
    setup({ bounded: false })
    expect(root().className).toBe('board')
  })

  it('every card is inside its lane list, while the title, count, header and footer are outside it', () => {
    setup({
      bounded: true,
      lanes: [
        {
          id: 'todo',
          title: 'To do',
          label: 'To do cards',
          empty: 'Nothing',
          count: 2,
          header: <p data-testid="note">last 30 days</p>,
          footer: <button type="button">More</button>,
        },
        ...LANES.slice(1),
      ],
    })
    const lane = screen.getByTestId('lane-todo')
    const list = lane.querySelector('ul.board-cards') as HTMLElement
    expect(list).not.toBeNull()
    for (const id of ['a', 'b']) expect(list.contains(screen.getByTestId(`card-${id}`))).toBe(true)
    for (const outside of [
      within(lane).getByRole('heading', { name: 'To do' }),
      within(lane).getByText('2'),
      screen.getByTestId('note'),
      within(lane).getByRole('button', { name: 'More' }),
    ]) {
      expect(lane.contains(outside)).toBe(true)
      expect(list.contains(outside)).toBe(false)
    }
  })

  it('a keyboard drag reports the move as on an unbounded board, and a refusing lane is still skipped', async () => {
    const { onMove } = setup({ bounded: true })
    const card = screen.getByTestId('card-a')
    card.focus()
    await press(card, 'Space')
    await press(card, 'ArrowRight')
    await press(card, 'Space')
    expect(onMove).toHaveBeenCalledExactlyOnceWith(ITEMS[0], 'doing', 'keyboard')

    cleanup()
    const refusing = setup({ bounded: true, canDrop: (_, lane) => lane !== 'doing' })
    const again = screen.getByTestId('card-a')
    again.focus()
    await press(again, 'Space')
    await press(again, 'ArrowRight')
    await press(again, 'Space')
    expect(refusing.onMove).not.toHaveBeenCalledWith(ITEMS[0], 'doing', expect.anything())
  })

  it('no list of cards takes part in pointer auto-scroll', () => {
    const list = document.createElement('ul')
    list.className = 'board-cards'
    expect(canAutoScroll(list)).toBe(false)
    expect(canAutoScroll(document.createElement('div'))).toBe(true)
    const board = document.createElement('div')
    board.className = 'board board-bounded'
    expect(canAutoScroll(board)).toBe(true)
    expect(canAutoScroll(document.documentElement)).toBe(true)
  })
})

describe('tokens.core.css: the bounded list (design S11, D36)', () => {
  const css = readFileSync(resolve(__dirname, '../styles/tokens.core.css'), 'utf8')
  const body = (selector: string) => {
    const start = css.indexOf(`${selector} {`)
    expect(start, selector).toBeGreaterThanOrEqual(0)
    return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  }

  it('caps and scrolls the list, with room for the focus ring and the scrollbar kept', () => {
    const rules = body('.board-bounded .board-cards')
    for (const declaration of [
      'max-height: min(34rem, 60vh);',
      'overflow-x: hidden;',
      'overflow-y: auto;',
      'padding: 4px;',
      'margin: -4px;',
      'scrollbar-gutter: stable;',
      'scroll-padding-block: 8px;',
    ])
      expect(rules, declaration).toContain(declaration)
    expect(rules).not.toContain('overscroll-behavior')
    expect(rules).not.toContain('scroll-behavior')
  })

  it('never squashes a card instead of scrolling', () => {
    expect(body('.board-bounded .board-cards > li')).toContain('flex-shrink: 0;')
  })
})

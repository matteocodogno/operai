import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Menu, MenuItem, MenuSeparator, placeMenu } from './Menu'

afterEach(cleanup)

function renderMenu(onAbout = vi.fn()) {
  render(
    <>
      <Menu triggerLabel="Suite menu" trigger="Logo" header="Alex Rivera">
        <MenuItem onClick={onAbout}>About</MenuItem>
        <a href="#profile" role="menuitem" className="menu-item">
          My profile
        </a>
        <MenuItem>Sign out</MenuItem>
      </Menu>
      <button type="button">Outside</button>
    </>,
  )
  return onAbout
}

describe('Menu', () => {
  it('is a menu button: closed until pressed, then focuses the first item', async () => {
    const user = userEvent.setup()
    renderMenu()
    const trigger = screen.getByRole('button', { name: 'Suite menu' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu')).toHaveTextContent('Alex Rivera')
    expect(screen.getByRole('menuitem', { name: 'About' })).toHaveFocus()
  })

  it('moves with the arrows (wrapping), Home and End', async () => {
    const user = userEvent.setup()
    renderMenu()
    await user.click(screen.getByRole('button', { name: 'Suite menu' }))
    const [about, profile, signOut] = screen.getAllByRole('menuitem')

    await user.keyboard('{ArrowDown}')
    expect(profile).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(signOut).toHaveFocus()
    await user.keyboard('{Home}')
    expect(about).toHaveFocus()
    await user.keyboard('{End}')
    expect(signOut).toHaveFocus()
  })

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup()
    renderMenu()
    const trigger = screen.getByRole('button', { name: 'Suite menu' })
    await user.click(trigger)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('closes when an item is chosen, on a click outside and on Tab', async () => {
    const user = userEvent.setup()
    const onAbout = renderMenu()
    const trigger = screen.getByRole('button', { name: 'Suite menu' })

    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: 'About' }))
    expect(onAbout).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(trigger)
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside' }))
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(trigger)
    await user.tab()
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('placeMenu', () => {
  const viewport = { width: 1000, height: 800 }
  const list = { width: 160, height: 100 }
  const trigger = { top: 100, bottom: 128, left: 400, right: 428 }

  it('opens below the trigger, lined up with its start or end edge', () => {
    expect(placeMenu(trigger, list, viewport, 'start')).toEqual({ top: 136, left: 400 })
    expect(placeMenu(trigger, list, viewport, 'end')).toEqual({ top: 136, left: 268 })
  })

  it('stays inside the window on either side, whatever the alignment asks', () => {
    const nearLeft = { ...trigger, left: 20, right: 48 }
    expect(placeMenu(nearLeft, list, viewport, 'end').left).toBe(8)
    const nearRight = { ...trigger, left: 980, right: 996 }
    expect(placeMenu(nearRight, list, viewport, 'start').left).toBe(1000 - 8 - 160)
  })

  it('opens above when it does not fit below', () => {
    const low = { top: 740, bottom: 768, left: 400, right: 428 }
    expect(placeMenu(low, list, viewport, 'start').top).toBe(740 - 8 - 100)
  })

  it('a list that fits on neither side takes the side with more room, limited to it', () => {
    const long = { width: 160, height: 900 }
    // Near the bottom: above has 740 - 16 = 724, below 16.
    const low = { top: 740, bottom: 768, left: 400, right: 428 }
    expect(placeMenu(low, long, viewport, 'start')).toEqual({ top: 8, left: 400, maxHeight: 724 })
    // Near the top: below has 800 - 16 - 128 = 656.
    expect(placeMenu(trigger, long, viewport, 'start')).toEqual({ top: 136, left: 400, maxHeight: 656 })
    // The same room on both sides: below, as a menu opens by default.
    const middle = { top: 386, bottom: 414, left: 400, right: 428 }
    expect(placeMenu(middle, long, viewport, 'start')).toEqual({ top: 422, left: 400, maxHeight: 370 })
  })

  it('a list that just fits is not limited; one pixel more is', () => {
    // Below the trigger there is room for exactly 656.
    expect(placeMenu(trigger, { width: 160, height: 656 }, viewport, 'start')).toEqual({ top: 136, left: 400 })
    expect(placeMenu(trigger, { width: 160, height: 657 }, viewport, 'start').maxHeight).toBe(656)
  })

  it('never limits a list to more than the window, or to nothing', () => {
    const long = { width: 160, height: 900 }
    // The trigger scrolled out below the window: the room above it is taller than the window.
    const gone = { top: 1000, bottom: 1028, left: 400, right: 428 }
    expect(placeMenu(gone, long, viewport, 'start')).toMatchObject({ maxHeight: 784, top: 8 })
    // A window with no room at all is left as it was: below, unlimited.
    const tiny = { width: 1000, height: 20 }
    expect(placeMenu({ top: 0, bottom: 20, left: 0, right: 28 }, long, tiny, 'start')).toEqual({ top: 28, left: 8 })
  })

  it('counts the window as fitting a list only up to its height less both margins', () => {
    // The trigger scrolled out above the window: below "fits" for any list, so the window's own limit decides.
    const gone = { top: -128, bottom: -100, left: 400, right: 428 }
    const at = (height: number) => placeMenu(gone, { width: 160, height }, viewport, 'start')
    expect(at(784)).toEqual({ top: -92, left: 400 })
    expect(at(785).maxHeight).toBeDefined()
    expect(at(799).maxHeight).toBeDefined()
    expect(at(815).maxHeight).toBeDefined()
  })

  it('opens above, unlimited, when the room above is exactly the list and its margins', () => {
    const exact = { top: 116, bottom: 144, left: 400, right: 428 }
    expect(placeMenu(exact, list, { width: 1000, height: 150 }, 'start')).toEqual({ top: 8, left: 400 })
  })

  it('is left unlimited when neither side has any room, never limited to nothing', () => {
    const squeezed = { top: 16, bottom: 36, left: 400, right: 428 }
    expect(placeMenu(squeezed, list, { width: 1000, height: 52 }, 'start')).toEqual({ top: 44, left: 400 })
  })
})

describe('Menu — a list taller than the window', () => {
  const PADDING = 8
  const ITEM = 36

  // jsdom has no layout: give the list its natural height, clamped by the max-height the menu sets on it.
  function stubLayout() {
    const natural = (list: HTMLElement) => list.querySelectorAll('[role="menuitem"]').length * ITEM + PADDING
    const shown = (list: HTMLElement) => Math.min(natural(list), parseFloat(list.style.maxHeight) || Infinity)
    const only = (of: (list: HTMLElement) => number) =>
      function (this: HTMLElement) {
        return this.getAttribute('role') === 'menu' ? of(this) : 0
      }
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(only(shown))
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(only(shown) as () => number)
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(only(natural) as () => number)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(160)
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 10,
      bottom: 38,
      left: 20,
      right: 48,
    } as DOMRect)
    // A browser ignores focus() on an element that is not visible, and the list is hidden until placed.
    const focus = HTMLElement.prototype.focus
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (!this.closest('[style*="visibility: hidden"]')) focus.call(this)
    })
  }
  const setWindowHeight = (height: number) => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
  }
  const height = window.innerHeight
  afterEach(() => {
    vi.restoreAllMocks()
    setWindowHeight(height)
  })

  function renderDesks(count: number) {
    render(
      <Menu triggerLabel="Desks" trigger="Desks">
        {Array.from({ length: count }, (_, index) => (
          <MenuItem key={index}>Desk {index + 1}</MenuItem>
        ))}
      </Menu>,
    )
  }

  async function openDesks(count: number) {
    const user = userEvent.setup()
    renderDesks(count)
    await user.click(screen.getByRole('button', { name: 'Desks' }))
    return user
  }

  it('is limited to the room and scrolls, and the arrows reach its last item', async () => {
    stubLayout()
    setWindowHeight(400)
    const user = await openDesks(30)
    const menu = screen.getByRole('menu')
    // 400 - 8 - (38 + 8)
    expect(menu.style.maxHeight).toBe('346px')
    expect(menu).toHaveClass('menu-list', 'menu-list-scrolls')
    // The first open, before the list was ever placed: focus is in the list, so the arrows work.
    expect(screen.getByRole('menuitem', { name: 'Desk 1' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('menuitem', { name: 'Desk 30' })).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(screen.getByRole('menuitem', { name: 'Desk 30' })).toHaveFocus()
  })

  it('keeps its limit when it scrolls, follows the window, and drops it once the list fits', async () => {
    stubLayout()
    setWindowHeight(400)
    await openDesks(30)
    const menu = screen.getByRole('menu')

    // Scrolling the list places it again, measuring a list already limited.
    fireEvent.scroll(menu)
    expect(menu.style.maxHeight).toBe('346px')
    expect(menu).toHaveClass('menu-list-scrolls')

    setWindowHeight(300)
    fireEvent.resize(window)
    expect(menu.style.maxHeight).toBe('246px')

    setWindowHeight(2000)
    fireEvent.resize(window)
    expect(menu.style.maxHeight).toBe('')
    expect(menu).not.toHaveClass('menu-list-scrolls')
  })

  it('a list that fits is placed as before: no limit, no scrolling', async () => {
    stubLayout()
    setWindowHeight(400)
    await openDesks(3)
    const menu = screen.getByRole('menu')
    expect(menu.style.maxHeight).toBe('')
    expect(menu.style.top).toBe('46px')
    expect(menu).not.toHaveClass('menu-list-scrolls')
  })

  const desk = (number: number) => screen.getByRole('menuitem', { name: `Desk ${number}` })

  it.each([
    [
      'pointer',
      (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Desks' })),
    ],
    [
      'keyboard',
      (user: ReturnType<typeof userEvent.setup>) => {
        screen.getByRole('button', { name: 'Desks' }).focus()
        return user.keyboard('{Enter}')
      },
    ],
  ])('a list that fits has the focus on its first item the first time it opens, by %s', async (_, open) => {
    stubLayout()
    setWindowHeight(400)
    const user = userEvent.setup()
    renderDesks(3)

    await open(user)
    expect(desk(1)).toHaveFocus()
    await user.keyboard('{End}')
    expect(desk(3)).toHaveFocus()
    await user.keyboard('{Home}')
    expect(desk(1)).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(desk(2)).toHaveFocus()

    // And every later open starts at the first item again.
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Desks' })).toHaveFocus()
    await open(user)
    expect(desk(1)).toHaveFocus()
  })

  it('does not take back a focus the person moved, when an open list is placed again and starts to scroll', async () => {
    stubLayout()
    setWindowHeight(400)
    render(<button type="button">Elsewhere</button>)
    const user = await openDesks(3)

    await user.keyboard('{ArrowDown}')
    setWindowHeight(100)
    fireEvent.resize(window)
    expect(screen.getByRole('menu')).toHaveClass('menu-list-scrolls')
    expect(desk(2)).toHaveFocus()

    setWindowHeight(400)
    fireEvent.resize(window)
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    act(() => elsewhere.focus())
    setWindowHeight(100)
    fireEvent.resize(window)
    expect(screen.getByRole('menu')).toHaveClass('menu-list-scrolls')
    expect(elsewhere).toHaveFocus()
  })
})

describe('Menu — icon trigger', () => {
  it('renders the trigger as a small secondary icon button and the list as a fixed panel', async () => {
    const user = userEvent.setup()
    render(
      <Menu triggerLabel="More actions" triggerVariant="icon" trigger="…">
        <MenuItem>Delete</MenuItem>
      </Menu>,
    )
    const trigger = screen.getByRole('button', { name: 'More actions' })
    expect(trigger).toHaveClass('btn', 'btn-secondary', 'btn-sm', 'btn-icon')
    await user.click(trigger)
    expect(screen.getByRole('menu').style.top).not.toBe('')
  })
})

describe('MenuItem tone and MenuSeparator', () => {
  it('a danger item carries the danger class; a separator is not an item, so the arrows skip it', async () => {
    const user = userEvent.setup()
    render(
      <Menu triggerLabel="Account" trigger="A">
        <MenuItem>Profile</MenuItem>
        <MenuSeparator />
        <MenuItem tone="danger">Sign out</MenuItem>
      </Menu>,
    )
    await user.click(screen.getByRole('button', { name: 'Account' }))
    const signOut = screen.getByRole('menuitem', { name: 'Sign out' })
    expect(signOut).toHaveClass('menu-item', 'menu-item-danger')
    expect(screen.getByRole('menuitem', { name: 'Profile' })).not.toHaveClass('menu-item-danger')
    expect(screen.getByRole('separator')).toHaveClass('menu-separator')
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
    await user.keyboard('{ArrowDown}')
    expect(signOut).toHaveFocus()
  })
})

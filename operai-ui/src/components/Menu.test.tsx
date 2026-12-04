import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Menu, MenuItem, placeMenu } from './Menu'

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

  it('opens above when it does not fit below, and below when it fits nowhere', () => {
    const low = { top: 740, bottom: 768, left: 400, right: 428 }
    expect(placeMenu(low, list, viewport, 'start').top).toBe(740 - 8 - 100)
    expect(placeMenu(low, { width: 160, height: 790 }, viewport, 'start').top).toBe(776)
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

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { cx } from '../lib/cx'

export type MenuProps = {
  /** The trigger's content: a logo, an avatar, an icon. */
  trigger: ReactNode
  /** The trigger's accessible name, when its content has none. */
  triggerLabel?: string
  /** Tooltip on the trigger (e.g. the full user name behind an avatar). */
  triggerTitle?: string
  /** `round` for an avatar trigger. */
  triggerShape?: 'square' | 'round'
  /**
   * `plain` (default): the trigger is its content (a logo, an avatar). `icon`: a
   * small secondary icon button, for a "more actions" trigger beside other buttons.
   */
  triggerVariant?: 'plain' | 'icon'
  /** Which edge of the trigger the menu lines up with. */
  align?: 'start' | 'end'
  /** Context above the items (who is signed in); not focusable. */
  header?: ReactNode
  /**
   * The items: `MenuItem` for an action, or a link with `role="menuitem"` and
   * `className="menu-item"` (a router `<Link>`). Selecting any item closes the menu.
   */
  children: ReactNode
  /** data-testids: `${prefix}-trigger`, `${prefix}` on the menu. */
  testIdPrefix?: string
}

const ITEM_SELECTOR = '[role="menuitem"]:not([aria-disabled="true"])'
/** Gap between the trigger and the list, and the least distance kept from the window's edges. */
const GAP = 8

/**
 * Where the open list goes, in window coordinates (it is `position: fixed`, so no
 * scrolling ancestor clips it and no neighbouring panel such as the shell's sidebar
 * covers it): below the trigger, lined up with its `align` edge, moved back inside
 * the window when it would cross an edge, and above the trigger when it does not
 * fit below. A list that fits on neither side goes to the side with more room
 * (below when both have the same) and `maxHeight` says how tall it may be there;
 * the menu then scrolls inside. `list.height` is always the list's full height.
 */
export function placeMenu(
  trigger: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>,
  list: { width: number; height: number },
  viewport: { width: number; height: number },
  align: 'start' | 'end',
): { top: number; left: number; maxHeight?: number } {
  const wanted = align === 'end' ? trigger.right - list.width : trigger.left
  const left = Math.max(GAP, Math.min(wanted, viewport.width - GAP - list.width))
  const below = trigger.bottom + GAP
  const fitsBelow = below + list.height <= viewport.height - GAP
  const above = trigger.top - GAP - list.height
  // Taller than the window, it fits on no side, wherever the trigger has scrolled to.
  const fitsWindow = list.height <= viewport.height - 2 * GAP
  if (fitsWindow && fitsBelow) return { top: below, left }
  if (fitsWindow && above >= GAP) return { top: above, left }
  // The room that is inside the window on each side, even when the trigger has scrolled out of it.
  const startBelow = Math.max(below, GAP)
  const roomBelow = viewport.height - GAP - startBelow
  const roomAbove = Math.min(trigger.top, viewport.height) - 2 * GAP
  if (Math.max(roomBelow, roomAbove) <= 0) return { top: below, left }
  return roomAbove > roomBelow
    ? { top: GAP, left, maxHeight: roomAbove }
    : { top: startBelow, left, maxHeight: roomBelow }
}

/**
 * Menu — a button that opens a short list of actions or links (the header's
 * logo and user menus). The menu follows the WAI-ARIA menu button pattern:
 * opening moves focus to the first item; ↑/↓ move between items (wrapping),
 * Home/End jump to the ends; Escape closes and returns focus to the trigger;
 * Tab, a click outside or choosing an item closes it. A list too tall for the
 * window scrolls inside, and the focused item is scrolled into view.
 */
export function Menu({
  trigger,
  triggerLabel,
  triggerTitle,
  triggerShape = 'square',
  triggerVariant = 'plain',
  align = 'start',
  header,
  children,
  testIdPrefix = 'menu',
}: MenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' })
  const scrolls = position.maxHeight !== undefined
  // False only until the first placement: `position` is kept while the menu is closed.
  const placed = position.visibility !== 'hidden'

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])

  // Placed before paint (so a reopened list never shows at its last place), and again
  // whenever anything scrolls or the window resizes, so the list follows its trigger. Placed
  // once more when it starts or stops scrolling, since a scrollbar can change its width.
  useLayoutEffect(() => {
    if (!open) return
    function place() {
      const trigger = triggerRef.current
      const list = menuRef.current
      if (!trigger || !list) return
      // The full height, also of a list already limited: what is shown plus what is scrolled away.
      const height = list.offsetHeight + Math.max(0, list.scrollHeight - list.clientHeight)
      setPosition(
        placeMenu(
          trigger.getBoundingClientRect(),
          { width: list.offsetWidth, height },
          { width: window.innerWidth, height: window.innerHeight },
          align,
        ),
      )
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, align, scrolls])

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    function onDocKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onDocKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onDocKeyDown)
    }
  }, [open])

  // Opening moves focus to the first item. On the first open that waits for the list to be placed:
  // until then it is hidden, and a browser ignores focus() on what is hidden.
  useEffect(() => {
    if (open && placed && !menuRef.current?.contains(document.activeElement)) items()[0]?.focus()
  }, [open, placed])

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const list = items()
    if (list.length === 0) return
    const current = list.indexOf(document.activeElement as HTMLElement)
    const move = (index: number) => {
      event.preventDefault()
      list[(index + list.length) % list.length].focus()
    }
    switch (event.key) {
      case 'ArrowDown':
        return move(current + 1)
      case 'ArrowUp':
        return move(current - 1)
      case 'Home':
        return move(0)
      case 'End':
        return move(list.length - 1)
      case 'Tab':
        setOpen(false)
    }
  }

  return (
    <div className="menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={cx(
          'menu-trigger',
          triggerShape === 'round' && 'menu-trigger-round',
          triggerVariant === 'icon' && 'btn btn-secondary btn-sm btn-icon',
        )}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerLabel}
        title={triggerTitle}
        onClick={() => setOpen((o) => !o)}
        data-testid={`${testIdPrefix}-trigger`}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          className={cx('menu-list', scrolls && 'menu-list-scrolls')}
          style={position}
          onKeyDown={onMenuKeyDown}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('[role="menuitem"]')) setOpen(false)
          }}
          data-testid={testIdPrefix}
        >
          {header && <div className="menu-header">{header}</div>}
          {children}
        </div>
      )}
    </div>
  )
}

export type MenuItemProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'role' | 'type'> & {
  /**
   * `danger`: an action that ends something (Sign out), drawn in the danger text colour so it stands apart from the
   * places the menu leads to. A link item takes the same look with `className="menu-item menu-item-danger"`.
   */
  tone?: 'danger'
}

/**
 * MenuItem — an action in a Menu. A link item is a `<Link role="menuitem" className="menu-item">`. An item may start
 * with an `<Icon>` (decorative: the item's text names it); the item lays the icon and the text out in one row.
 */
export function MenuItem({ className, tone, ...rest }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      className={cx('menu-item', tone === 'danger' && 'menu-item-danger', className)}
      {...rest}
    />
  )
}

/** MenuSeparator — a rule between groups of items. Not an item: the arrows skip it. */
export function MenuSeparator() {
  return <div role="separator" className="menu-separator" />
}

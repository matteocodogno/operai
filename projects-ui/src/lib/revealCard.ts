/**
 * Bringing a card that a move put in another lane into view (specs/20261221-service-desk AC-6.12, AC-6.13, plan P14).
 * The decision (which card, which lane, when, whether to focus) is `TaskBoard`'s; this holds the arithmetic and the two
 * DOM actions. Nothing here names a library class or a test id, and no scroll is animated.
 */

export type Box = { top: number; bottom: number }

/** The list's geometry `scrollTopToReveal` reads: its viewport box, its scroll offset and its scroll padding. */
export type ListBox = {
  top: number
  clientTop: number
  clientHeight: number
  scrollTop: number
  paddingTop: number
  paddingBottom: number
}

/**
 * The list's new `scrollTop` so that `card` is wholly inside its visible box less the scroll padding, or null when it
 * already is. Above the box, or taller than it, the card's top goes on the padded top; below it, its bottom goes on the
 * padded bottom: the nearest edge, never centred. Pure.
 */
export function scrollTopToReveal(list: ListBox, card: Box): number | null {
  const viewTop = list.top + list.clientTop + list.paddingTop
  const viewBottom = list.top + list.clientTop + list.clientHeight - list.paddingBottom
  if (card.top >= viewTop && card.bottom <= viewBottom) return null
  if (card.top < viewTop || card.bottom - card.top > viewBottom - viewTop) return list.scrollTop + (card.top - viewTop)
  return list.scrollTop + (card.bottom - viewBottom)
}

/** A computed length as a number: `auto` (or anything unreadable) is no room at all. */
const length = (value: string): number => {
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** `card`'s nearest ancestor inside `within` that scrolls vertically (its computed `overflow-y` is `auto` or `scroll`). */
function scrollingAncestor(card: HTMLElement, within: HTMLElement): HTMLElement | null {
  for (let node = card.parentElement; node !== null && node !== within; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return node
  }
  return null
}

/**
 * Scrolls the card's nearest vertically scrolling ancestor inside `within` (the lane) so the whole card shows, and
 * moves nothing else: not the page, not another lane's list, not the board sideways. A lane whose list does not scroll
 * (under its bound, or against a shell that predates the bound's rules) has no such ancestor and nothing happens. The
 * assignment is instant: nothing sets `scroll-behavior`.
 */
export function revealInList(card: HTMLElement, within: HTMLElement): void {
  const list = scrollingAncestor(card, within)
  if (list === null) return
  const style = getComputedStyle(list)
  const target = scrollTopToReveal(
    {
      top: list.getBoundingClientRect().top,
      clientTop: list.clientTop,
      clientHeight: list.clientHeight,
      scrollTop: list.scrollTop,
      paddingTop: length(style.scrollPaddingTop),
      paddingBottom: length(style.scrollPaddingBottom),
    },
    card.getBoundingClientRect(),
  )
  if (target !== null) list.scrollTop = target
}

/**
 * Focuses the card if the focus is nowhere (null or the body); anything else holding it (the drawer, a dialog, a field)
 * keeps it. If the card is then not wholly in the window, the page scrolls the least that shows it (WCAG 2.4.11): the
 * one case where the page moves, and only for a card that took the focus.
 */
export function focusMovedCard(card: HTMLElement): void {
  const active = document.activeElement
  if (active !== null && active !== document.body) return
  // `focusVisible` asks for the ring where the browser supports it; TypeScript's lib does not list it yet.
  const options: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, focusVisible: true }
  card.focus(options)
  const box = card.getBoundingClientRect()
  if (box.top < 0 || box.bottom > window.innerHeight || box.left < 0 || box.right > window.innerWidth) {
    card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

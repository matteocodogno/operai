/**
 * @vitest-environment jsdom
 *
 * Bringing a moved card into view (specs/20261221-service-desk AC-6.12, AC-6.13, plan P14): the arithmetic that says
 * where a list should scroll (`scrollTopToReveal`), the helper that scrolls the card's list and nothing else
 * (`revealInList`) and the focus guard (`focusMovedCard`). jsdom lays nothing out, so every box is a stub.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusMovedCard, revealInList, scrollTopToReveal } from './revealCard'

/** A list box from y=100 to y=644 (544 px, as `min(34rem, 60vh)` at 1280 x 720), 8 px of scroll padding each side. */
const LIST = { top: 100, clientTop: 0, clientHeight: 544, scrollTop: 300, paddingTop: 8, paddingBottom: 8 }
// The padded box is 108 to 636.
const card = (top: number, height = 90) => ({ top, bottom: top + height })

describe('scrollTopToReveal', () => {
  it('is null for a card wholly inside the padded box, and for one exactly on the padding line', () => {
    expect(scrollTopToReveal(LIST, card(200))).toBeNull()
    expect(scrollTopToReveal(LIST, card(108))).toBeNull()
    expect(scrollTopToReveal(LIST, card(636 - 90))).toBeNull()
  })

  it('puts the bottom of a card below the box on the padded bottom', () => {
    // Bottom at 700: 64 px under the padded bottom (636).
    expect(scrollTopToReveal(LIST, card(610))).toBe(300 + (700 - 636))
  })

  it('puts the top of a card above the box on the padded top', () => {
    expect(scrollTopToReveal(LIST, card(40))).toBe(300 + (40 - 108))
  })

  it('puts the top of a card taller than the box on the padded top', () => {
    expect(scrollTopToReveal(LIST, card(150, 700))).toBe(300 + (150 - 108))
    expect(scrollTopToReveal(LIST, card(60, 700))).toBe(300 + (60 - 108))
  })

  it('counts clientTop (a border) into the visible box', () => {
    const bordered = { ...LIST, clientTop: 2 }
    // The padded box is now 110 to 638: a card at 108 is 2 px too high.
    expect(scrollTopToReveal(bordered, card(108))).toBe(300 - 2)
    expect(scrollTopToReveal(bordered, card(638 - 90))).toBeNull()
  })

  it('reads a padding of 0 (what `auto` parses to) as no room', () => {
    const flush = { ...LIST, paddingTop: 0, paddingBottom: 0 }
    expect(scrollTopToReveal(flush, card(100))).toBeNull()
    expect(scrollTopToReveal(flush, card(560))).toBe(300 + (650 - 644))
  })
})

/** `section` > `ul` > `li` > card, with boxes stubbed and a `scrollTop` that jsdom would keep at 0. */
function lane(listStyle: string, boxes: { list: DOMRect; card: DOMRect }, scrollTop = 300) {
  const section = document.createElement('section')
  const list = document.createElement('ul')
  list.setAttribute('style', listStyle)
  const item = document.createElement('li')
  const cardElement = document.createElement('div')
  item.append(cardElement)
  list.append(item)
  section.append(list)
  document.body.append(section)
  let top = scrollTop
  const writes: number[] = []
  Object.defineProperty(list, 'scrollTop', {
    get: () => top,
    set: (value: number) => {
      top = value
      writes.push(value)
    },
  })
  Object.defineProperty(list, 'clientHeight', { value: 544 })
  Object.defineProperty(list, 'clientTop', { value: 0 })
  list.getBoundingClientRect = () => boxes.list
  cardElement.getBoundingClientRect = () => boxes.card
  return { section, list, cardElement, writes }
}
const rect = (top: number, height: number) =>
  ({ top, bottom: top + height, height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('revealInList', () => {
  // jsdom does not expand the `scroll-padding-block` shorthand into its longhands, which is what a browser's computed
  // style reports (and what the helper reads): the two longhands stand for it here.
  const SCROLLING = 'overflow-y: auto; scroll-padding-top: 8px; scroll-padding-bottom: 8px'

  it('sets only the list’s scrollTop, and calls neither scrollIntoView nor window.scrollTo', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const { section, cardElement, writes } = lane(SCROLLING, { list: rect(100, 544), card: rect(610, 90) })

    revealInList(cardElement, section)

    expect(writes).toEqual([300 + (700 - 636)])
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('does nothing for a card already inside the padded box', () => {
    const { section, cardElement, writes } = lane(SCROLLING, { list: rect(100, 544), card: rect(200, 90) })
    revealInList(cardElement, section)
    expect(writes).toEqual([])
  })

  it('does nothing on a list that does not scroll (overflow-y: visible)', () => {
    const { section, cardElement, writes } = lane('overflow-y: visible', { list: rect(100, 544), card: rect(610, 90) })
    revealInList(cardElement, section)
    expect(writes).toEqual([])
  })

  it('does not look for a scrolling ancestor outside the lane', () => {
    const outer = document.createElement('div')
    outer.setAttribute('style', 'overflow-y: auto')
    const writes: number[] = []
    Object.defineProperty(outer, 'scrollTop', { get: () => 0, set: (value: number) => writes.push(value) })
    document.body.append(outer)
    const section = document.createElement('section')
    const cardElement = document.createElement('div')
    section.append(cardElement)
    outer.append(section)
    cardElement.getBoundingClientRect = () => rect(900, 90)
    revealInList(cardElement, section)
    expect(writes).toEqual([])
  })
})

describe('focusMovedCard', () => {
  const placed = (box: DOMRect) => {
    const cardElement = document.createElement('div')
    cardElement.tabIndex = 0
    cardElement.getBoundingClientRect = () => box
    document.body.append(cardElement)
    return cardElement
  }

  it('focuses the card while the focus is on the body, without the browser’s own scroll', () => {
    const cardElement = placed(rect(200, 90))
    const focus = vi.spyOn(cardElement, 'focus')
    focusMovedCard(cardElement)
    expect(document.activeElement).toBe(cardElement)
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true, focusVisible: true })
  })

  it('leaves the focus on a control outside the board', () => {
    const button = document.createElement('button')
    document.body.append(button)
    button.focus()
    const cardElement = placed(rect(200, 90))
    focusMovedCard(cardElement)
    expect(document.activeElement).toBe(button)
  })

  it('does not scroll the page for a card wholly in the window', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    focusMovedCard(placed(rect(200, 90)))
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('scrolls the page the least, once, when the card ends below the window', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const cardElement = placed(rect(window.innerHeight - 40, 90))
    focusMovedCard(cardElement)
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', inline: 'nearest' })
    expect(scrollIntoView.mock.contexts[0]).toBe(cardElement)
  })

  it('scrolls the page for a card above the window too, and never when it did not take the focus', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    focusMovedCard(placed(rect(-30, 90)))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)

    scrollIntoView.mockClear()
    const button = document.createElement('button')
    document.body.append(button)
    button.focus()
    focusMovedCard(placed(rect(window.innerHeight - 40, 90)))
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})

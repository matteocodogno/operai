// @vitest-environment jsdom
/**
 * AC-3.8, AC-10.3: the desk menu never makes the page wider than the screen. jsdom has no layout, so the widths are
 * measured in a browser (T34); what is held here is that every box from the button down to the name may be narrower
 * than the name, without which the cap on the name, which grows with the text, decides the button's width.
 */
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { catalogs } from '../strings'
import { ACME, BETA, fakeApi, renderPortal, signedIn } from '../test-support/portal'

const t = catalogs.en.frame
const LONG = { ...ACME, name: `Assistenza${'x'.repeat(50)}` }

async function trigger() {
  fakeApi({ 'GET /me': signedIn(LONG, BETA) })
  const page = renderPortal(`/d/${LONG.id}`)
  const button = await screen.findByRole('button', { name: t.changeDeskCurrent(LONG.name) })
  return { ...page, button }
}

describe('DeskMenu', () => {
  it('cuts the name on the screen and keeps it whole in the label of the button', async () => {
    const { button } = await trigger()
    const name = button.querySelector('.truncate')!
    expect(name.textContent).toBe(LONG.name)
    expect(name.classList.contains('max-w-60')).toBe(true)
    expect(button.getAttribute('aria-label')).toBe(t.changeDeskCurrent(LONG.name))
  })

  it('lets the button and everything in it be narrower than the name', async () => {
    const { button } = await trigger()
    // The library's `.menu` does not shrink, so the box around it does, and the button is held to it.
    const box = button.closest('.menu')!.parentElement!
    expect([...box.classList]).toEqual(
      expect.arrayContaining(['max-w-full', 'min-w-0', '[&_.menu-trigger]:max-w-full']),
    )
    // A flex item is at least as wide as its content unless it says otherwise.
    expect(button.firstElementChild!.classList.contains('min-w-0')).toBe(true)
  })

  // Not colour alone (design § Accessibility): the current desk carries a mark, the others keep its room empty.
  it.each([
    [`/d/${LONG.id}`, LONG.name],
    [`/d/${BETA.id}`, BETA.name],
    [`/d/${BETA.id}/new`, BETA.name],
  ])('marks the desk of %s, and it alone, seen and read out', async (address, current) => {
    fakeApi({ 'GET /me': signedIn(LONG, BETA) })
    const { user } = renderPortal(address)
    await user.click(await screen.findByRole('button', { name: t.changeDeskCurrent(current) }))
    const marked = screen.getAllByRole('menuitem').map((item) => ({
      name: item.textContent,
      current: item.getAttribute('aria-current') !== null,
      // jsdom has no styles: `invisible` is what hides the mark.
      mark: !item.querySelector('svg')!.classList.contains('invisible'),
    }))
    expect(marked).toEqual(
      [LONG.name, BETA.name].map((name) => ({ name, current: name === current, mark: name === current })),
    )
  })

  it('opens on the current desk and gives the focus back on Escape', async () => {
    const { button, user } = await trigger()
    button.focus()
    await user.keyboard('{Enter}')
    const items = screen.getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([LONG.name, BETA.name])
    expect(items.map((item) => item.getAttribute('aria-current'))).toEqual(['page', null])
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
  })
})

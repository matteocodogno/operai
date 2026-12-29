/** The name a screen puts on the browser tab and the focus it takes when the guest moves to it. */
import { useContext, useEffect, useLayoutEffect, type RefObject } from 'react'
import { FrameTitleContext } from './title'

/** The screen shown last, so that the first one a page load shows leaves the focus where the browser put it. */
let lastScreen: string | null = null
/** Until a title is first known, the tab keeps what index.html has. */
let titled = false

export const forgetScreens = () => {
  lastScreen = null
  titled = false
}

/** A route change focuses the new screen's heading (design § Accessibility). `screen` names what is shown. */
export function useScreenFocus(screen: string, heading?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const previous = lastScreen
    lastScreen = screen
    if (previous !== null && previous !== screen) heading?.current?.focus()
  }, [screen, heading])
}

/** Tab titles hold no personal data and no ticket text: only the kind of screen, which the frame adds to the title. */
export function useTabTitle(screen: string | null): void {
  const { nameScreen } = useContext(FrameTitleContext)
  useLayoutEffect(() => {
    nameScreen(screen)
    return () => nameScreen(null)
  }, [screen, nameScreen])
}

/**
 * The frame's one writing of the tab's title. `title` is the header's; `fallback` stands alone while the header
 * has none, so that a title that was there does not stay behind its page.
 */
export function useDocumentTitle(screen: string | null, title: string | null, fallback: string): void {
  useLayoutEffect(() => {
    if (title === null && !titled) return
    titled = true
    document.title = title === null ? fallback : screen ? `${screen} · ${title}` : title
  }, [screen, title, fallback])
}

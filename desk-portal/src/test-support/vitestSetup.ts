import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'
import { forgetScreens } from '../lib/screens'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  forgetScreens()
  if (typeof window !== 'undefined') {
    window.localStorage.clear()
    document.documentElement.removeAttribute('lang')
  }
})

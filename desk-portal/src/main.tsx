import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from './components/LocaleProvider'
import { SessionProvider } from './components/SessionProvider'
import { createPortalRouter } from './router'
import './index.css'
import './styles/fonts.css'
// After the library's sheet, where TipTap would have put its own <style>.
import './styles/prosemirror.css'

const router = createPortalRouter()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider>
      <SessionProvider>
        <RouterProvider router={router} />
      </SessionProvider>
    </LocaleProvider>
  </StrictMode>,
)

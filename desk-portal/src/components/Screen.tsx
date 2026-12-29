import type { ReactNode } from 'react'

/** The narrow column for a state that has no `ToolLayout` of its own. A page with a title uses `ToolLayout`. */
export function Screen({ children }: { children: ReactNode }) {
  return (
    <div className="tool-width-narrow">
      <div className="tool-container tool-main">{children}</div>
    </div>
  )
}

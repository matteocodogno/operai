/** Moves between the guest's desks without signing in again (AC-3.8). Shown only with two or more. */
import { Icon, Menu } from '@operai/ui'
import { Link } from '@tanstack/react-router'
import { useStrings } from '../lib/localeContext'
import type { PortalDesk } from '../lib/types'

export function DeskMenu({ desks, currentId }: { desks: PortalDesk[]; currentId?: string }) {
  const t = useStrings().frame
  const current = desks.find((desk) => desk.id === currentId)
  // The name's cap grows with the text, past the screen's width, and the library's `.menu` does not shrink: the box
  // around it does, the button is held to that box and the name is cut sooner (AC-3.8).
  return (
    <div className="max-w-full min-w-0 [&_.menu-trigger]:max-w-full">
      <Menu
        testIdPrefix="desk-menu"
        triggerLabel={current ? t.changeDeskCurrent(current.name) : t.changeDesk}
        trigger={
          <span className="flex min-w-0 items-center gap-1 rounded-md border border-rule px-2 py-1 text-sm text-text">
            <span className="max-w-60 truncate">{current?.name ?? t.changeDesk}</span>
            <Icon name="chevron-down" />
          </span>
        }
      >
        {desks.map((desk) => (
          <Link
            key={desk.id}
            to="/d/$deskId"
            params={{ deskId: desk.id }}
            role="menuitem"
            className="menu-item"
            aria-current={desk.id === currentId ? 'true' : undefined}
          >
            {/* Not colour alone: the current desk carries a mark. */}
            <Icon name="check" className={desk.id === currentId ? undefined : 'invisible'} />
            <span className="min-w-0 wrap-anywhere">{desk.name}</span>
          </Link>
        ))}
      </Menu>
    </div>
  )
}

/**
 * UserMenu — presentational component.
 *
 * Relocated from estimai-ui/src/components/UserMenu.tsx (T6, specs/20260709-suite-shell,
 * AC-1.4; originally T8, specs/20260606-ui-auth-integration) — as-is structurally.
 *
 * Renders the signed-in user's avatar as a button that opens a dropdown menu
 * containing the full name/email, a "My profile" link, and the sign-out control.
 *
 * Convention: receives all data and callbacks as props — no authClient, no fetch, no
 * session logic inside this component (project CLAUDE.md). The one exception is the
 * `onSignOut` default below: it's wired directly to the shell's shared session module
 * (`shell/session`, T4) so sign-out always terminates the suite-wide session rather than
 * a re-created auth client — still overridable via props for tests/composition.
 *
 * "My profile" (T15, specs/20260803-employee-address, US-6 AC-6.1, ADR 20260804-shell-identity-scoped-non-tool-screens-account-route):
 * one new `role="menuitem"` row, between the identity block and "Sign out"
 * (design.md "`UserMenu` addition"), linking to the new `/account` route
 * (T14's `AccountScreen`, router.tsx) — a real `<Link>` (not a `<button>` +
 * manual navigate) so it participates in normal link semantics
 * (open-in-new-tab, keyboard activation) like every other in-suite
 * navigation. This is the ONLY existing entry point to that route (design.md
 * F6: "any signed-in user → UserMenu → 'My profile' → /account").
 *
 * "My devices" (T42, specs/20261006-hardware-inventory, AC-4.1, ADR 20261006-ungated-second-federated-entry-of-a-gated-remote): a second
 * real `<Link role="menuitem">` directly after "My profile", to the ungated
 * `/devices` route. Shown to every signed-in user — no permission check here,
 * by design (the route and `/me/*` API are identity-scoped).
 *
 * "My meetings" (specs/20261104-meetings, AC-10.1, ADR 20261006-ungated-second-federated-entry-of-a-gated-remote shape): a third real
 * `<Link role="menuitem">` after "My devices", to the ungated `/my-meetings`
 * route. Shown to every signed-in user — no permission check here, by design (a
 * participant without `meetings:access` still reads the meetings they were added to).
 *
 * "My calendar" (specs/20261126-meeting-scheduling, T51, AC-8.1): a real `<Link role="menuitem">` directly after
 * "My meetings", to the Calendar page `/meetings/calendar`. Unlike its neighbours it is GATED: the page belongs to the
 * Meetings tool (spec A4), so the row is rendered only for holders of `meetings:access` (`usePermissions().apps`).
 * `usePermissions()` resolves synchronously to the empty set while `/authz/me` is in flight (and on any failure), so the
 * row is absent until permissions resolve and never flashes for a user without the grant. The route guard
 * (`createToolAccessBeforeLoad('meetings')`) stays the authority; this only avoids offering a dead link.
 *
 * "My hours" (specs/20261112-time-tracking, AC-5.1, ADR 20261112-hours-ui-ungated-remote): a fourth real `<Link role="menuitem">`
 * after "My meetings", to the ungated `/hours` route. Shown to every signed-in user — no permission
 * check here, by design (recording your own hours is not a tool grant). It is shown only when the shell was
 * built with `VITE_HOURS_API_URL` (`isHoursConfigured`): a shell deployed before hours-api and hours-ui exist
 * offers no entry that could only fail.
 *
 * The menu itself — opening, keyboard (arrows, Home/End, Escape back to the
 * avatar), closing on choice or outside click — is the library `Menu`
 * (decisions D-60), shared with LogoMenu.
 *
 * i18n (INC-24/25): every label comes from the shell strings module, whose
 * language the library resolves once for the whole suite (`selectStrings`).
 * The menu's own `navigator.language` detection is gone.
 */

import { Link } from '@tanstack/react-router'
import { Menu, MenuItem } from '@operai/ui'
import { isHoursConfigured } from '../lib/hoursConfig'
import { signOut, usePermissions } from '../lib/session'
import { strings } from '../strings'

type UserMenuUser = {
  name?: string | null
  email?: string | null
  image?: string | null
}

type UserMenuProps = {
  user: UserMenuUser
  onSignOut?: () => void
  /** Whether to offer "My hours"; defaults to whether the shell was built with an hours-api origin. */
  showHours?: boolean
}

// `/my-meetings/$` is a splat route (the remote has an inner router), and the
// router's typed `to` only knows its `$` form; like Sidebar's `tool.to`, the
// bare prefix is passed as a plain string so the link renders `/my-meetings`.
const MY_MEETINGS_PATH: string = '/my-meetings'
// Same for `/hours/$` (specs/20261112-time-tracking, ADR 20261112-hours-ui-ungated-remote): the remote has an inner router.
const MY_HOURS_PATH: string = '/hours'

const defaultOnSignOut = (): void => {
  void signOut()
}

const UserMenu = ({ user, onSignOut = defaultOnSignOut, showHours = isHoursConfigured() }: UserMenuProps) => {
  const { apps } = usePermissions()
  const showCalendar = apps.includes('meetings')
  const displayName = user.name || user.email || strings.userMenu.accountFallback
  const initial = displayName.charAt(0).toUpperCase()
  // Show the email as a secondary line only when we also have a distinct name.
  const secondary = user.name && user.email ? user.email : null

  return (
    <Menu
      triggerShape="round"
      triggerTitle={displayName}
      align="end"
      testIdPrefix="user-menu"
      trigger={
        user.image ? (
          <img
            src={user.image}
            alt={displayName}
            // Google (lh3.googleusercontent.com) and other providers 403/429 avatar
            // requests that carry a cross-origin Referer header — omit it so the
            // avatar actually loads.
            referrerPolicy="no-referrer"
            className="w-7 h-7 rounded-full object-cover border border-rule shrink-0"
            aria-label={displayName}
          />
        ) : (
          <span
            className="w-7 h-7 rounded-full bg-acc/20 text-acc text-2xs font-bold font-mono flex items-center justify-center shrink-0 border border-acc/30"
            aria-label={displayName}
          >
            {initial}
          </span>
        )
      }
      header={
        <>
          <div className="truncate">{displayName}</div>
          {secondary && <div className="menu-header-secondary truncate">{secondary}</div>}
        </>
      }
    >
      <Link to="/account" role="menuitem" className="menu-item">
        {strings.userMenu.myProfile}
      </Link>
      <Link to="/devices" role="menuitem" className="menu-item">
        {strings.userMenu.myDevices}
      </Link>
      <Link to={MY_MEETINGS_PATH} role="menuitem" className="menu-item">
        {strings.userMenu.myMeetings}
      </Link>
      {showCalendar && (
        // `/meetings/$` is the typed splat route (the remote has an inner router), so — like MY_MEETINGS_PATH — the
        // Calendar page's path is widened to a plain string; written inline on `to` (a technical attribute) so the
        // no-hardcoded-strings scan reads it as wiring.
        <Link to={'/meetings/calendar' as string} role="menuitem" className="menu-item">
          {strings.userMenu.myCalendar}
        </Link>
      )}
      {showHours && (
        <Link to={MY_HOURS_PATH} role="menuitem" className="menu-item">
          {strings.userMenu.myHours}
        </Link>
      )}
      <MenuItem onClick={onSignOut}>{strings.userMenu.signOut}</MenuItem>
    </Menu>
  )
}

export default UserMenu

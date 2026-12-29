/**
 * deskApi — the typed calls for a project's service desk (specs/20261221-service-desk, plan § API contracts, projects-api:
 * desk management). `projects:access` reads, `project:manage` for the project's entity writes.
 *
 *   GET   /projects/{id}/desk   → 200 DeskView | 404 `desk_not_found` | 404 `project_not_found`
 *   POST  /projects/{id}/desk   {defaultAssigneeId} → 201 DeskView                         (activating: no precondition)
 *   PATCH /projects/{id}/desk   If-Match {active?, defaultAssigneeId?, title?} → 200 DeskView
 *
 * The title guests see (specs/20261221-service-desk-portal, plan § Contracts): `title` is the desk's own, `null` = none. In a
 * `PATCH`, `null`, `""` or a title with nothing that can be seen removes it; a title the server's rule refuses is 400 `validation_failed`,
 * `field: "title"`.
 *
 * Every write of an existing desk sends the version the page holds (`If-Match`, ADR
 * 20260807-optimistic-concurrency-version-if-match-cas-amends-0004), and the answer carries the version to send next.
 * On a closed or cancelled project every write except deactivating is refused with 409 `project_not_open` (R-D32, P10).
 *   POST   /projects/{id}/desk/guests {email, name?} → 201 GuestAdded  (no precondition; 429 with `Retry-After`)
 *   DELETE /projects/{id}/desk/guests/{guestId}      → 200 GuestRemoved (no precondition)
 *
 *   GET    /projects/{id}/desk/contacts             → 200 DeskContacts      (specs/20261221-service-desk-portal P15)
 *   GET    /projects/{id}/desk/contacts/{contactId} → 200 DeskContactDetail | 404 `contact_not_found`
 *
 * The contacts are the client's people as the CRM holds them: personal data, kept in the add dialog's memory only. Both
 * reads are refused like an add (`forbidden`, `out_of_scope`, `project_not_open`, `desk_inactive`) and answer 503
 * `crm_unavailable` when the CRM cannot be read.
 *
 * A guest write answers the desk's version after it (R-D33, `ETag` too) and the card holds that one next: there is no
 * `GET` between a guest write and the next desk write.
 */
import { strings } from '../strings'
import { ApiError, getJson, sendJson } from './api'

type Init = { signal?: AbortSignal }

/** One address on the desk's list. The email is personal data: shown, never logged, never in a test id or URL. */
export type DeskEntry = { guestId: string; email: string; name: string | null; addedAt: string }

export type DeskView = {
  id: string
  projectId: string
  active: boolean
  activatedAt: string
  deactivatedAt: string | null
  /** `onProject` is `null` when the people on the project could not be read: unknown is never "no longer on it" (AC-1.6). */
  defaultAssignee: { id: string; name: string | null; onProject: boolean | null }
  /** The current entries only, sorted by label. */
  guests: DeskEntry[]
  version: number
  may: { manage: boolean }
  /** The desk's own title, `null` while it has none. Absent from a projects-api older than the title. */
  title?: string | null
  /** The deployment's default title, what guests see while `title` is `null`. Absent from an older projects-api. */
  defaultTitle?: string
}

/** What became of the access email sent after an add (specs/20261221-service-desk-portal AC-2.4). */
export type AccessEmail = 'sent' | 'failed' | 'skipped'

/**
 * R-D33: the entry just added and the desk's version after the add. `accessEmail` is absent from a projects-api older
 * than the portal.
 */
export type GuestAdded = { entry: DeskEntry; version: number; accessEmail?: AccessEmail }
/** R-D33: the desk's version after the removal. */
export type GuestRemoved = { version: number }

/** A contact as the list gives it: never with an address. */
export type DeskContact = { id: string; name: string; jobTitle: string | null }
export type DeskContacts = { items: DeskContact[]; truncated: boolean }
/** The one contact chosen, with the address the CRM holds, if it holds one. */
export type DeskContactDetail = { name: string; email: string | null }

/** What a desk write may change; at least one member (the server refuses an empty body). */
export type DeskPatch = { active?: boolean; defaultAssigneeId?: string; title?: string | null }

const deskPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/desk`

export const getDesk = (projectId: string, init?: Init) => getJson<DeskView>(deskPath(projectId), init)

/** 422 `internal_project`, 409 `desk_exists` | `project_not_open`, 422 `assignee_not_on_project`, 503 `teams_unavailable`. */
export const activateDesk = (projectId: string, defaultAssigneeId: string) =>
  sendJson<DeskView>(deskPath(projectId), 'POST', { defaultAssigneeId })

/** Deactivate, reactivate, or change the default assignee or the title, at the version the caller holds. */
export const updateDesk = (projectId: string, version: number, patch: DeskPatch) =>
  sendJson<DeskView>(deskPath(projectId), 'PATCH', patch, version)

/**
 * Add an entry to the list. The body carries the address (never put in a URL or a log) and an optional name.
 * 422 `domain_not_allowed`, 409 `already_listed` | `desk_inactive` | `project_not_open`, 400 `validation_failed`.
 */
export const addGuest = (projectId: string, body: { email: string; name?: string }) =>
  sendJson<GuestAdded>(`${deskPath(projectId)}/guests`, 'POST', body)

const contactsPath = (projectId: string) => `${deskPath(projectId)}/contacts`

export const getDeskContacts = (projectId: string, init?: Init) => getJson<DeskContacts>(contactsPath(projectId), init)

export const getDeskContact = (projectId: string, contactId: string, init?: Init) =>
  getJson<DeskContactDetail>(`${contactsPath(projectId)}/${encodeURIComponent(contactId)}`, init)

/** Remove an entry by its id. 404 `guest_not_listed` (somebody removed it first), 409 `project_not_open`. */
export const removeGuest = (projectId: string, guestId: string) =>
  sendJson<GuestRemoved>(`${deskPath(projectId)}/guests/${encodeURIComponent(guestId)}`, 'DELETE')

/** The refusals of the desk routes that the Desk card words itself. */
export const DESK_REFUSALS = [
  'desk_exists',
  'project_not_open',
  'assignee_not_on_project',
  'teams_unavailable',
  'domain_not_allowed',
  'already_listed',
  'desk_inactive',
  'guest_not_listed',
  'forbidden',
  'out_of_scope',
] as const
export type DeskRefusal = (typeof DESK_REFUSALS)[number]

export const deskRefusalOf = (error: unknown): DeskRefusal | null =>
  error instanceof ApiError ? (DESK_REFUSALS.find((code) => code === error.code) ?? null) : null

/** The chosen contact left the CRM, or is no longer this client's: one answer for both. */
export const isContactGone = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404 && error.code === 'contact_not_found'

/** A project with no desk answers 404 `desk_not_found`; any other 404 (`project_not_found`) is a failure. */
export const isDeskNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404 && error.code === 'desk_not_found'

/** The wording of a refused write that is the same for every dialog of the Desk card (403, and auth being unavailable). */
export function commonRefusal(failure: unknown): string | null {
  const refusal = deskRefusalOf(failure)
  if (refusal === 'forbidden' || refusal === 'out_of_scope') return strings.desk.errors.forbidden
  if (failure instanceof ApiError && failure.status === 503 && failure.code !== 'teams_unavailable') {
    return `${strings.common.authUnavailable.heading}. ${strings.common.authUnavailable.body}`
  }
  return null
}

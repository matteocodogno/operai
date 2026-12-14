/**
 * The wire shapes of projects-api (specs/20261103-projects, specs/20261103-projects-handoff
 * tasks.md § API contracts "projects-api — shapes (T23)") and of the `auth`
 * directory read. Ids are text (cuids), dates are `YYYY-MM-DD`, and no amount,
 * price or rate exists anywhere (specs/20261103-projects AC-2.9).
 *
 * A project has 0..1 **terms** (its dates and the type-specific delivery terms)
 * and 0..1 **purchase order** (born only from a won deal, together with its
 * project; D38). A hand-made project never has a purchase order.
 */

export type Entity = 'welld_ch' | 'welld_it'
export type ProjectType = 't_and_m' | 'fixed_price' | 'maintenance' | 'saas' | 'internal'
export type ProjectState = 'planned' | 'active' | 'on_hold' | 'closed' | 'cancelled'
export type HourPackageKind = 'capacity' | 'yearly'

/** A user as the API reports them: the live name (`null` when unknown), and whether the account is deleted. */
export type Person = { id: string; name: string | null; deleted: boolean }

/** `name` is `null` when crm-api cannot answer (fail soft). */
export type CompanyRef = { id: string; name: string | null }

/** One row of `GET /companies?q=`: what the company picker offers. */
export type CompanyChoice = { id: string; name: string; entity: Entity }

/**
 * One row of `GET /queue/{dealId}/contacts` or `GET /projects/{id}/purchase-order/contacts`: a non-archived
 * CRM contact of the company the server derives, which the referent can be (AC-3.6). Never stored.
 */
export type ContactChoice = { id: string; name: string; jobTitle: string | null }

export type Page<T> = { items: T[]; total: number; page: number; pageSize: number }

/**
 * `GET /scope`: what the caller may do (UX gating only; the server's 403 is the gate, ADR 20260716-refund-api-authorization-enforcing-resource-server).
 * `take`: the entities whose won deals they may take (`handoff:take`, sales and admins; D37) —
 * the queue exists for them only. `oversees`: `purchase-order:receive` covers every entity (the
 * admin case), which lets them pick a project manager in an ops-manager's place (D47).
 */
export type Scope = { manage: Entity[]; managesAll: boolean; bexio: boolean; take: Entity[]; oversees: boolean }

export type ProjectSummary = {
  id: string
  name: string
  type: ProjectType
  state: ProjectState
  entity: Entity
  /** Every client type, `saas` included, has a company; `internal` has none (D40). */
  company: CompanyRef | null
  /** `null` only while `awaitingProjectManager`. */
  projectManager: Person | null
  /** Made from a deal whose ops-manager has not picked a project manager yet (D42). */
  awaitingProjectManager: boolean
}

/**
 * The deal a purchase order was made from, read live from the CRM on every request: `title` and
 * `won` are `null` when crm-api cannot answer, and `won: false` is the "no longer won" notice (AC-2.3).
 */
export type DealRef = { id: string; title: string | null; won: boolean | null }

/**
 * The referent of a purchase order, read live from the CRM and never stored (D49): `status`
 * `unavailable` (CRM down) carries `null` values; no referent at all (none set, or the contact
 * was erased) is `PurchaseOrder.referent === null`.
 */
export type Referent = {
  id: string
  status: 'ok' | 'unavailable'
  name: string | null
  jobTitle: string | null
  email: string | null
  phone: string | null
}

export type PurchaseOrder = {
  id: string
  deal: DealRef
  /** The deal's EstimAI estimate at creation (AC-3.2); `null` for a deal without one. */
  estimate: { id: string } | null
  bexioOrderId: string | null
  referent: Referent | null
  /** Assigned at creation; the only person (besides an admin) who picks the project manager (D46). */
  opsManager: Person
  version: number
}

// ─── Terms (by project type) ─────────────────────────────────────────────────

/** Take-in-charge times in whole working days, 0–60. The UI prefills 1 / 3 (specs/20261103-projects AC-2.5). */
export type Sla = { highDays: number; normalDays: number }

export type HourPackage = {
  hours: number
  kind: HourPackageKind
  startDate: string
  /** Only a `capacity` package expires. */
  expiryDate?: string | null
}

/**
 * The package period projects-api derives on read (specs/20261112-project-hours AC-1.1–1.3, AC-1.9; plan § Consumption):
 * a yearly package's period 12 months long that holds today, a capacity package's `[start, expiry]` (or `[start, today]`
 * without an expiry). `ended` is `true` only for a capacity package past its expiry, whose period then stays the
 * final one (D83). The server owns the Europe/Zurich day, so the browser never works a period out itself.
 */
export type CurrentPeriod = { from: string; to: string; ended: boolean }

export type Position = { profile: string; plannedManDays: number }

export type FixedPriceTerms = { deadline: string; estimatedManDays?: number | null; maxEffortManDays: number }
export type SlaAndHoursTerms = { sla?: Sla | null; hourPackage?: HourPackage | null }
export type TAndMTerms = { positions: Position[] }

/** The type-specific members a request carries (`internal` has no terms; `{}` is a valid empty `saas` set). */
export type TermsMembers = FixedPriceTerms | SlaAndHoursTerms | TAndMTerms

/**
 * What a request carries as terms — the create of the terms routes, a hand-made create's `terms` and the
 * take's `terms` (strict): the dates, and the type's members **nested** under `terms`, as `Terms` reads back
 * (specs/20261103-projects-handoff tasks.md § API contracts "projects-api — shapes (T23)"). Built in one place, `lib/termsRequest.ts`.
 */
export type TermsInput = { startDate: string; endDate?: string | null; terms?: TermsMembers }

/**
 * What the terms routes' PATCH takes: any of the dates and the members. `terms`, when sent, replaces the
 * type's members whole (the rule of the old specs/20261103-projects contract PATCH); `endDate: null` reopens ended terms.
 */
export type TermsPatch = { startDate?: string; endDate?: string | null; terms?: TermsMembers }

/** The types that have terms: `internal` has none. */
export type TermsType = Exclude<ProjectType, 'internal'>

/** What `Terms.terms` reads back, by type: the members are `null` where the type's set does not use them. */
export type FixedPriceTermsView = { deadline: string; estimatedManDays: number | null; maxEffortManDays: number }
export type SlaAndHoursTermsView = {
  sla: Sla | null
  hourPackage:
    | (HourPackage & {
        expiryDate: string | null
        /**
         * `null` before the package's start date (no period is current, A51). Absent from a projects-api that predates
         * the Hours card: read it through `lib/consumption.ts`, which treats an absent period as nothing to compare.
         */
        currentPeriod?: CurrentPeriod | null
      })
    | null
}
export type TAndMTermsView = { positions: Position[] }
export type TermsView = FixedPriceTermsView | SlaAndHoursTermsView | TAndMTermsView

/**
 * The terms of a project, as read (`Project.terms`, and the answer of the terms routes, whose `ETag` is
 * `version`): the dates, and the type-specific members nested under `terms` — which view it is says `type`.
 */
type TermsOf<Type extends TermsType, View extends TermsView> = {
  id: string
  type: Type
  startDate: string
  endDate: string | null
  terms: View
  version: number
  /**
   * The Europe/Zurich business day projects-api derived `currentPeriod` for (`YYYY-MM-DD`; specs/20261112-project-hours
   * AC-5.29, D-P7), kept until the project is read again. Absent from a projects-api that predates it: no time elapsed
   * and no date signal then, never the browser's own day (R10).
   */
  asOf?: string
}
export type Terms =
  | TermsOf<'fixed_price', FixedPriceTermsView>
  | TermsOf<'maintenance' | 'saas', SlaAndHoursTermsView>
  | TermsOf<'t_and_m', TAndMTermsView>

/**
 * One member of an attached team as the page shows it (specs/20261126-teams D10): `name` is `null` for a
 * deactivated member (`deleted`), `projectsAccess` is "holds access to Projects" (AC-4.7).
 */
export type TeamMemberView = { id: string; name: string | null; deleted: boolean; projectsAccess: boolean }

/**
 * A team attached to a project. Projects keep no copy of a name or a member (AC-1.3): `name` and `archived` are
 * `null` together when the team could not be read, `members` is `null` when they "could not be loaded" (AC-5.4).
 */
export type AttachedTeamView = {
  id: string
  name: string | null
  archived: boolean | null
  members: TeamMemberView[] | null
}

/** Why the page's team read did not complete (plan D15): a closed enum, so a value the UI does not know reads as `unavailable`. */
export type TeamsStatus = 'complete' | 'unavailable' | 'rate_limited'

/**
 * One row of `GET /attached-teams`: a team attached to at least one project. `name` and `archived` are `null` for a team
 * auth could not describe (fail soft: the filter still reaches its projects).
 */
export type TeamFilterOption = { id: string; name: string | null; archived: boolean | null }

/** One row of `GET /attachable-teams?q=`: an active team that can be attached. */
export type AttachableTeam = { id: string; name: string }

export type Project = {
  id: string
  name: string
  type: ProjectType
  state: ProjectState
  /** The state an `on_hold` project left (and may return to); `null` in every other state. */
  stateBeforeHold: ProjectState | null
  entity: Entity
  company: CompanyRef | null
  /** `null` only while `awaitingProjectManager`; once set it is never cleared (AC-4.9). */
  projectManager: Person | null
  awaitingProjectManager: boolean
  team: Person[]
  /**
   * The five team fields (specs/20261126-teams, plan § API contracts): every answer that carries a project sets
   * them together. Optional only so that a projects-api that predates teams reads as "no teams" and never
   * throws (the UI ships after the API); the card fails toward "could not be loaded", never toward silence.
   */
  /** The attached teams, in attach order. */
  teams?: AttachedTeamView[]
  /** Who is on the project: manager, listed people and counted team members, each once; the known part when incomplete. */
  onProject?: Person[]
  /** False when an attached team's members could not be loaded. */
  onProjectComplete?: boolean
  teamsStatus?: TeamsStatus | null
  /** Whole seconds until the person's own limit lets the page read teams again (1..600); set with `rate_limited`. */
  teamsRetryAfterSeconds?: number | null
  /** `null` on a hand-made project, which never has one (AC-5.2). */
  purchaseOrder: PurchaseOrder | null
  /** Always there with a purchase order; optional on a hand-made project (AC-5.3). */
  terms: Terms | null
  /**
   * The CRM deal of the public tender this project was taken from (US-10): such a project has no purchase
   * order. `null` otherwise; absent from a server that predates tenders.
   */
  tenderDealId?: string | null
  /** From the terms; `null` without. */
  startDate: string | null
  endDate: string | null
  version: number
  createdAt: string
  updatedAt: string
}

// ─── The to-start queue and taking a deal (specs/20261103-projects-handoff) ────────────────────────

/** A won deal no project has taken. No amount, currency, owner or notes exist on it (D14). */
export type QueueItem = {
  dealId: string
  title: string
  entity: Entity
  company: CompanyRef
  /** When the deal was won; `null` only if crm-api sends none. */
  wonAt: string | null
  estimate: { id: string; name: string } | null
  /**
   * `tender`: a won public tender (US-10), taken without a purchase order, with its project manager chosen at
   * the take. Absent from a server that predates tenders: read it through `isTender`.
   */
  kind?: QueueItemKind
}

export type QueueItemKind = 'standard' | 'tender'

/** A queued deal is a public tender only when the server says so: an absent `kind` is a standard deal. */
export const isTender = (item: Pick<QueueItem, 'kind'>): boolean => item.kind === 'tender'

/** `GET /queue`: `truncated` when the CRM has more won deals than the 500 it returns (A26). */
export type QueueList = { items: QueueItem[]; truncated: boolean }

/** The client types a project taken from a deal can have (AC-1.2): `saas` is one (D40), `internal` is not. */
export type DealProjectType = 't_and_m' | 'fixed_price' | 'maintenance' | 'saas'

/**
 * `GET /queue/{dealId}/ops-managers` (AC-4.1): the holders of the ops-manager role for the deal's entity
 * and the admins (`admin`, listed last). `prefillId` is the one role holder when there is exactly one.
 */
export type OpsManagerChoice = { id: string; name: string | null; admin: boolean }
export type OpsManagerList = { items: OpsManagerChoice[]; prefillId: string | null }

/** One row of `auth GET /authz/users/directory` (ADR 20261006-user-directory-endpoint-capability-gated). */
export type DirectoryUser = { id: string; name: string | null; email: string; entity: string | null }

/**
 * One meeting scheduled from a task, as activities-api carries it on a task payload
 * (specs/20261126-meeting-scheduling, AC-6.6): the planned start and whether it is cancelled, never the
 * title (A1). The title comes from meetings-api, and only for a reader who can open the meeting.
 */
export type ScheduledMeeting = { meetingId: string; plannedStart: string; cancelled: boolean }

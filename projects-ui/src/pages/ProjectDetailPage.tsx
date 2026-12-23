import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { Banner, Button, Card, FactList, Icon, PageHeader, StatePanel, formatDate } from '@operai/ui'
import { EntityBadge, ProjectStateBadge, ProjectTypeBadge } from '../components/Badges'
import PickProjectManagerDialog from '../components/PickProjectManagerDialog'
import ProjectEditDialog from '../components/ProjectEditDialog'
import DeskCard from '../components/DeskCard'
import HoursSection from '../components/HoursSection'
import { LoadFailure, Loading, Saved, StaleWriteBanner } from '../components/LoadState'
import MeetingsSection from '../components/MeetingsSection'
import PurchaseOrderCard from '../components/PurchaseOrderCard'
import RecordHoursAction from '../components/RecordHoursAction'
import StateActions from '../components/StateActions'
import TasksCard from '../components/TasksCard'
import { ticketFilterShown } from '../components/TaskModel'
import TeamCard from '../components/TeamCard'
import TermsCard from '../components/TermsCard'
import { useCurrentUserId } from '../hooks/useCurrentUserId'
import { DeskProvider, useDeskResource } from '../hooks/useDesk'
import { useResource } from '../hooks/useResource'
import { useScope } from '../hooks/useScope'
import { statusOf } from '../lib/errors'
import { personName } from '../lib/people'
import { crmDealHref } from '../lib/links'
import { getProject } from '../lib/projectsApi'
import { mayRecordOnProject, recordHoursPropsOf } from '../lib/recordHours'
import type { Project } from '../lib/types'
import { strings } from '../strings'

const BackLink = () => (
  <Link to="/" className="link" data-testid="project-detail-back">
    <Icon name="arrow-left" /> {strings.project.back}
  </Link>
)

/** What the company row says: the client (every client type, `saas` included, has one — D40) or "Internal". */
function companyFact(project: Project): { term: string; value: string } {
  const t = strings.project.details
  if (project.type === 'internal') return { term: t.company, value: t.internal }
  return { term: t.company, value: project.company?.name ?? t.companyUnavailable }
}

/**
 * AwaitingNotice — a project made from a deal has no project manager until its purchase order's ops-manager
 * picks one (D42, AC-4.6): the notice names them and links to the purchase order card, for everyone who can
 * read the project. "Pick project manager" is for that ops-manager (the signed-in user is the one the PO was
 * assigned to) and for an admin who oversees every purchase order (`scope.oversees`, D47) — UX only: the
 * server refuses anyone else (403 `not_ops_manager`).
 */
function AwaitingNotice({ project, canPick, onPick }: { project: Project; canPick: boolean; onPick: () => void }) {
  const t = strings.project.awaiting
  const po = project.purchaseOrder
  if (po === null) return null
  return (
    <Banner
      tone="info"
      title={t.title}
      data-testid="project-awaiting"
      actions={
        canPick && (
          <Button
            size="sm"
            variant="primary"
            aria-haspopup="dialog"
            onClick={onPick}
            data-testid="project-pick-manager"
          >
            {t.pick}
          </Button>
        )
      }
    >
      {t.body(personName(po.opsManager))}{' '}
      <Link to="/$id" params={{ id: project.id }} hash="purchase-order" className="link">
        {t.seePurchaseOrder}
      </Link>
    </Banner>
  )
}

/** The Tasks card, told by the page's one desk read whether to offer "Tickets only" (design D-3, S9). Under the `DeskProvider`. */
function TasksSection({
  project,
  canManage,
  currentUserId,
}: {
  project: Project
  canManage: boolean
  currentUserId: string | null
}) {
  const desk = useDeskResource()
  return (
    <TasksCard
      project={project}
      canManage={canManage}
      currentUserId={currentUserId}
      showTicketFilter={ticketFilterShown(project.type, desk)}
      desk={desk}
    />
  )
}

/**
 * ProjectDetailPage — one project (specs/20261103-projects US-1; specs/20261103-projects-handoff US-2, US-3, US-4, US-5): its details with the dates
 * from its terms, the team, the tasks (specs/20261110-activities), and — by what the project has — a **Purchase order** card (a project made from a
 * won deal: the deal, the "no longer won" notice, the estimate, the Bexio order id, its terms) or a **Terms**
 * card (a hand-made one, which never has a purchase order, AC-5.2; or one taken from a won public tender,
 * US-10, which has none either and says "From a tender" among its details, linking to the deal in the CRM). A holder of manage projects for the
 * project's entity gets the state actions and the edit dialogs; anyone else reads (the server's 403 is
 * the gate, ADR 20260716-refund-api-authorization-enforcing-resource-server). The type of a project never changes (A30), so there is no control for it. A project
 * awaiting its project manager carries the notice of `AwaitingNotice`, and no control on this page clears a
 * project manager (AC-4.9).
 */
export default function ProjectDetailPage() {
  const t = strings.project
  const { id } = useParams({ from: '/$id' })
  const titleId = useId()
  const currentUserId = useCurrentUserId()
  const load = useCallback((signal: AbortSignal) => getProject(id, { signal }), [id])
  const resource = useResource(load)
  const { canManageEntity, oversees } = useScope()
  const [saved, setSaved] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState(false)
  // The button that opens the pick dialog goes with the notice once a manager is picked, so the dialog has
  // nowhere to give focus back to: the page takes it to its heading (QE A1). A counter, not a flag, so each
  // pick is a new request and the effect has no state to reset.
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [headingFocusRequests, setHeadingFocusRequests] = useState(0)
  useEffect(() => {
    if (headingFocusRequests > 0) headingRef.current?.focus()
  }, [headingFocusRequests])

  if (resource.status === 'loading') return <Loading label={t.loading} />
  if (resource.status === 'error') {
    if (statusOf(resource.error) === 404)
      return (
        <section aria-labelledby={titleId}>
          <PageHeader title={t.notFoundTitle} titleId={titleId} back={<BackLink />} />
          <StatePanel role="alert" focusOnMount title={t.notFoundTitle} testId="project-not-found">
            {t.notFoundBody}
          </StatePanel>
        </section>
      )
    return <LoadFailure error={resource.error} onRetry={resource.retry} />
  }

  const project = resource.data!
  const canManage = canManageEntity(project.entity)
  // Record hours is offered to the project's manager and its team, whatever they may manage (AC-1.1, AC-1.2): a
  // convenience of this page; hours-api decides every save (ADR 20261116-record-hours-widget-through-the-host-extension-seam).
  const canRecordHours = mayRecordOnProject(project, currentUserId)
  const changed = (next: Project, message: string) => {
    resource.replace(next)
    setSaved(message)
    setStale(false)
    setActionError(null)
  }
  // A write of the terms or the purchase order changes what the project derives from them (dates, versions): read it again.
  const recordChanged = (message: string) => {
    setSaved(message)
    setStale(false)
    setActionError(null)
    getProject(id).then(resource.replace, () => resource.retry())
  }
  // The Retry of a Teams banner (design S6, G8): `resource.retry` would show the loading state and unmount the Team
  // card, losing the focus Retry holds and its "checked again" line, so the project is read again IN PLACE, as
  // `recordChanged` does. A read that fails outright is the page's own load failure (through `retry`).
  const reloadInPlace = (): Promise<Project | null> =>
    getProject(id).then(
      (next) => {
        resource.replace(next)
        return next
      },
      () => {
        resource.retry()
        return null
      },
    )
  const company = companyFact(project)
  // The deal behind this project, when it is no longer won in the CRM: read live, nothing is changed by it (AC-2.3).
  const po = project.purchaseOrder
  const reopenedDeal = po?.deal.won === false ? (po.deal.title ?? strings.purchaseOrder.card.dealUnavailable) : null
  const dateFacts = [
    {
      id: 'start',
      term: t.details.startDate,
      value: project.startDate ? formatDate(project.startDate) : strings.common.none,
    },
    {
      id: 'end',
      term: t.details.endDate,
      value: project.endDate
        ? formatDate(project.endDate)
        : project.terms !== null
          ? t.details.openEnded
          : strings.common.none,
    },
  ]

  return (
    <section aria-labelledby={titleId} data-testid="project-detail-page" data-project-id={project.id}>
      <PageHeader
        title={project.name}
        titleId={titleId}
        headingRef={headingRef}
        focusableHeading
        status={<ProjectStateBadge state={project.state} />}
        back={<BackLink />}
        actions={
          (canRecordHours || canManage) && (
            <>
              {canRecordHours && <RecordHoursAction {...recordHoursPropsOf(project)} />}
              {canManage && (
                <StateActions
                  project={project}
                  onChanged={changed}
                  onStale={() => setStale(true)}
                  onError={setActionError}
                />
              )}
            </>
          )
        }
      />
      <div className="flex flex-col gap-4">
        {stale && (
          <StaleWriteBanner
            onReload={() => {
              setStale(false)
              resource.retry()
            }}
          />
        )}
        {actionError && (
          <Banner
            tone="danger"
            title={t.errors.title}
            onDismiss={() => setActionError(null)}
            dismissLabel={strings.common.dismiss}
            data-testid="project-action-error"
          >
            {actionError}
          </Banner>
        )}
        {saved && <Saved message={saved} onDismiss={() => setSaved(null)} />}
        {!canManage && <Banner tone="info">{t.readOnly}</Banner>}
        {project.awaitingProjectManager && (
          <AwaitingNotice
            project={project}
            canPick={po !== null && (currentUserId === po.opsManager.id || oversees)}
            onPick={() => setPicking(true)}
          />
        )}
        {reopenedDeal !== null && (
          <Banner tone="warning" title={t.dealNotWon.title} data-testid="project-deal-not-won">
            {t.dealNotWon.body(reopenedDeal)}
          </Banner>
        )}
        <Card
          title={t.details.title}
          action={
            canManage && (
              <Button size="sm" aria-haspopup="dialog" onClick={() => setEditing(true)} data-testid="project-edit">
                {t.details.edit}
              </Button>
            )
          }
        >
          <FactList
            testId="project-facts"
            items={[
              { id: 'type', term: t.details.type, value: <ProjectTypeBadge type={project.type} /> },
              { id: 'entity', term: t.details.entity, value: <EntityBadge entity={project.entity} /> },
              { id: 'company', term: company.term, value: company.value },
              {
                id: 'pm',
                term: t.details.projectManager,
                value: project.awaitingProjectManager
                  ? t.details.awaitingProjectManager
                  : personName(project.projectManager, currentUserId),
              },
              ...dateFacts,
              // A project taken from a won public tender (US-10) has no purchase order: say where it came from.
              ...(project.tenderDealId
                ? [
                    {
                      id: 'origin',
                      term: t.details.origin,
                      value: (
                        <a href={crmDealHref(project.tenderDealId)} className="link" data-testid="project-from-tender">
                          {t.details.fromTender}
                        </a>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </Card>
        {/* The ONE Hours card (specs/20261112-project-hours, D80): what the terms sold against the hours used, then hours-ui's panel. */}
        <HoursSection projectId={project.id} terms={project.terms} state={project.state} />
        <TeamCard
          project={project}
          currentUserId={currentUserId}
          canManage={canManage}
          onSaved={changed}
          onStale={() => setStale(true)}
          onReloadTeams={reloadInPlace}
        />
        {/* The desk is read ONCE here (design D-3), by a provider so that its answer re-renders only the cards that use it; an
            internal project has none (AC-1.4, D-2): no request, no card. The Tasks card joins this provider for its "Tickets only" filter (T12). */}
        <DeskProvider projectId={project.id} enabled={project.type !== 'internal'}>
          {project.type !== 'internal' && (
            <DeskCard
              project={project}
              canManage={canManage}
              onProjectChanged={() => {
                void reloadInPlace()
              }}
            />
          )}
          <TasksSection project={project} canManage={canManage} currentUserId={currentUserId} />
        </DeskProvider>
        <MeetingsSection projectId={project.id} />
        {project.purchaseOrder !== null ? (
          <PurchaseOrderCard
            project={project}
            canManage={canManage}
            onChanged={recordChanged}
            onStale={() => setStale(true)}
          />
        ) : (
          <TermsCard project={project} canManage={canManage} onChanged={recordChanged} onStale={() => setStale(true)} />
        )}
      </div>
      {picking && (
        <PickProjectManagerDialog
          project={project}
          onCancel={() => setPicking(false)}
          onSaved={(next) => {
            setPicking(false)
            changed(next, t.saved.projectManager)
            setHeadingFocusRequests((count) => count + 1)
          }}
          onStale={() => {
            setPicking(false)
            setStale(true)
          }}
        />
      )}
      {editing && (
        <ProjectEditDialog
          project={project}
          currentUserId={currentUserId}
          onCancel={() => setEditing(false)}
          onSaved={(next) => {
            setEditing(false)
            changed(next, t.saved.details)
          }}
          onStale={() => {
            setEditing(false)
            setStale(true)
          }}
        />
      )}
    </section>
  )
}

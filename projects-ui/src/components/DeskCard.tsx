import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Field,
  FormDialog,
  StatePanel,
  VisuallyHidden,
  formatDate,
} from '@operai/ui'
import { useCurrentUserId } from '../hooks/useCurrentUserId'
import { useDeskResource } from '../hooks/useDesk'
import { useDeskWrite } from '../hooks/useDeskWrite'
import { useRefusedFieldFocus } from '../hooks/useRefusedFieldFocus'
import { ApiError, isStaleWrite } from '../lib/api'
import { afterDeskWrite, entryLabel, parseDeskTitle } from '../lib/desk'
import type { ParsedDeskTitle } from '../lib/desk'
import { activateDesk, updateDesk } from '../lib/deskApi'
import type { AccessEmail, DeskEntry, DeskRefusal, DeskView } from '../lib/deskApi'
import { isClosedState } from '../lib/domain'
import { assignable, personName } from '../lib/people'
import type { Project } from '../lib/types'
import { strings } from '../strings'
import { DeskStatusBadge } from './Badges'
import DeskGuests from './DeskGuests'
import { LoadFailure, Loading, Saved, StaleWriteBanner } from './LoadState'

type DialogHandlers = {
  /** A write that was refused because the project is closed or cancelled (409 `project_not_open`): the card reads again when the dialog closes. */
  onClosedRefused: () => void
  onStale: () => void
  onCancel: () => void
}

/**
 * AssigneeDialog — choose the desk's default assignee among the people on the project: one `FormDialog`, its own form,
 * mounted beside the card (ADR 20261118). `ActivateDialog` and `ChangeAssigneeDialog` say what it starts from and what it
 * sends. The server re-checks the person on the project (422 `assignee_not_on_project`, 503 `teams_unavailable`) and every
 * other refusal (F1 step 4, F3 step 4).
 */
function AssigneeDialog({
  project,
  copy,
  description,
  hint,
  note = null,
  proposedId,
  currentId = null,
  closedMessage,
  request,
  onRefusal = () => false,
  onDone,
  onClosedRefused,
  onStale,
  onCancel,
  testIdBase,
}: DialogHandlers & {
  project: Project
  copy: { title: string; submit: string; busy: string }
  description?: string
  hint: string
  /** One more sentence after the hint. */
  note?: string | null
  /** Selected at the start, when they can be chosen. */
  proposedId: string | null
  /** The assignee now: choosing them again changes nothing, so it cannot be sent. */
  currentId?: string | null
  closedMessage?: string
  request: (assigneeId: string) => Promise<DeskView>
  /** A refusal of this use of the dialog alone; true when handled. */
  onRefusal?: (refusal: DeskRefusal | null) => boolean
  onDone: (view: DeskView) => void
  /** `${base}-dialog` and `${base}-assignee`. */
  testIdBase: string
}) {
  const currentUserId = useCurrentUserId()
  const people = assignable(project)
  const [selected, setSelected] = useState(() =>
    proposedId !== null && people.some((person) => person.id === proposedId) ? proposedId : '',
  )
  const [fieldError, setFieldError] = useState<string | null>(null)
  const { fieldsRef, focusRefused } = useRefusedFieldFocus()
  const write = useDeskWrite({ onClosedRefused, closedMessage })

  const hints = [
    people.length === 0 ? strings.desk.picker.nobody : hint,
    note,
    project.onProjectComplete === false ? strings.desk.picker.incomplete : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' ')
  const canSubmit = selected !== '' && selected !== currentId && !write.blocked

  const submit = () => {
    if (!canSubmit) return
    setFieldError(null)
    write.send(
      () => request(selected),
      onDone,
      (refusal, failure) => {
        if (isStaleWrite(failure)) onStale()
        else if (refusal === 'assignee_not_on_project') {
          setFieldError(strings.desk.errors.notOnProject)
          focusRefused()
        } else if (refusal === 'teams_unavailable') write.setError(strings.desk.errors.teamsUnavailable)
        else return onRefusal(refusal)
        return true
      },
    )
  }

  return (
    <FormDialog
      title={copy.title}
      description={description}
      submitLabel={copy.submit}
      busyLabel={copy.busy}
      cancelLabel={strings.common.cancel}
      closeLabel={strings.common.close}
      busy={write.busy}
      canSubmit={canSubmit}
      error={write.error}
      onSubmit={submit}
      onCancel={onCancel}
      testIdPrefix={`${testIdBase}-dialog`}
    >
      <div ref={fieldsRef} className="contents">
        <Field
          label={strings.desk.picker.label}
          required
          hint={hints}
          error={fieldError ?? undefined}
          testId={`${testIdBase}-assignee`}
        >
          {(control) => (
            <select {...control} value={selected} onChange={(event) => setSelected(event.target.value)}>
              {selected === '' && <option value="">{strings.desk.picker.choose}</option>}
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {personName(person, currentUserId)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </FormDialog>
  )
}

type AssigneeDialogUse = DialogHandlers & { project: Project; onDone: (view: DeskView) => void }

/** The **Activate** dialog (S2, AC-1.1), the project manager proposed (AC-1.2). */
function ActivateDialog({
  onExists,
  ...use
}: AssigneeDialogUse & {
  /** 409 `desk_exists`: somebody activated it first. */
  onExists: () => void
}) {
  return (
    <AssigneeDialog
      {...use}
      copy={strings.desk.activateDialog}
      description={strings.desk.activateDialog.intro}
      hint={strings.desk.picker.hint}
      proposedId={use.project.projectManager?.id ?? null}
      closedMessage={strings.desk.errors.projectClosed}
      request={(assigneeId) => activateDesk(use.project.id, assigneeId)}
      onRefusal={(refusal) => {
        if (refusal !== 'desk_exists') return false
        onExists()
        return true
      }}
      testIdBase="project-desk-activate"
    />
  )
}

/** The **Change default assignee** dialog (S4, AC-1.5). Someone who left the project is named, never preselected (AC-1.6). */
function ChangeAssigneeDialog({ desk, ...use }: AssigneeDialogUse & { desk: DeskView }) {
  const current = desk.defaultAssignee
  const left = current.onProject === false
  return (
    <AssigneeDialog
      {...use}
      copy={strings.desk.changeDialog}
      hint={strings.desk.changeDialog.hint}
      note={left ? strings.desk.changeDialog.current(current.name ?? strings.people.picker.noName) : null}
      proposedId={left ? null : current.id}
      currentId={current.id}
      request={(defaultAssigneeId) => updateDesk(use.project.id, desk.version, { defaultAssigneeId })}
      testIdBase="project-desk-change"
    />
  )
}

/** Why the title typed cannot be sent, in the dialog's words; `null` when it can. */
function titleProblem(parsed: ParsedDeskTitle): string | null {
  if (parsed.ok) return null
  const t = strings.desk.titleDialog
  return parsed.reason === 'too_long' ? t.tooLong(parsed.count) : t.badCharacter
}

/**
 * TitleDialog — the title the desk's guests see (specs/20261221-service-desk-portal AC-10.2 to AC-10.6, design W5): one field,
 * prefilled with the desk's own title, empty when it has none. A field emptied, or left with nothing that can be seen (D52),
 * removes it. The input has no `maxLength`, which
 * would cut a pasted title without a word (AC-10.4): the server's rule is checked here, on submit and on leaving a changed
 * field, and the server decides again. Save is unavailable while it would change nothing: the title that would be sent is the
 * one the desk has. A value the rule refuses is compared as typed, so that pressing Save says why.
 */
function TitleDialog({
  project,
  desk,
  defaultTitle,
  onDone,
  onClosedRefused,
  onStale,
  onCancel,
}: DialogHandlers & {
  project: Project
  desk: DeskView
  defaultTitle: string
  onDone: (view: DeskView) => void
}) {
  const t = strings.desk.titleDialog
  const own = desk.title ?? null
  const [text, setText] = useState(own ?? '')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const { fieldsRef, focusRefused } = useRefusedFieldFocus()
  const write = useDeskWrite({ onClosedRefused })
  const parsed = parseDeskTitle(text)
  const canSubmit = (parsed.ok ? parsed.title : text.trim() || null) !== own && !write.blocked

  const refuse = (message: string | null) => {
    setFieldError(message)
    focusRefused()
  }

  const submit = () => {
    if (!canSubmit) return
    if (!parsed.ok) return refuse(titleProblem(parsed))
    setFieldError(null)
    write.send(
      () => updateDesk(project.id, desk.version, { title: parsed.title }),
      onDone,
      (_refusal, failure) => {
        if (isStaleWrite(failure)) onStale()
        else if (failure instanceof ApiError && failure.status === 400 && failure.code === 'validation_failed') {
          refuse(t.refused)
        } else return false
        return true
      },
    )
  }

  return (
    <FormDialog
      title={t.title}
      description={t.where}
      submitLabel={t.submit}
      busyLabel={t.busy}
      cancelLabel={strings.common.cancel}
      closeLabel={strings.common.close}
      busy={write.busy}
      canSubmit={canSubmit}
      error={write.error}
      onSubmit={submit}
      onCancel={onCancel}
      testIdPrefix="project-desk-title-dialog"
    >
      <div ref={fieldsRef} className="contents">
        <Field
          label={t.label}
          hint={t.hint(defaultTitle)}
          error={fieldError ?? undefined}
          testId="project-desk-title-field"
        >
          {(control) => (
            <input
              {...control}
              type="text"
              autoComplete="off"
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setFieldError(null)
              }}
              onBlur={() => {
                // Only ever adds a message: what the server refused passes this check, and its refusal must stay.
                const problem = titleProblem(parsed)
                if (problem !== null && text !== (own ?? '')) setFieldError(problem)
              }}
            />
          )}
        </Field>
      </div>
    </FormDialog>
  )
}

/**
 * ToggleDialog — the confirmation of Deactivate (danger, D-6) and of Reactivate (primary), S3. It says what stays: the
 * tickets unchanged (AC-1.8) and the list kept (AC-1.9); on a closed or cancelled project the sentence about reactivating
 * says it cannot be done there. The write carries the version the card holds.
 */
function ToggleDialog({
  project,
  desk,
  onDone,
  onClosedRefused,
  onStale,
  onCancel,
}: DialogHandlers & { project: Project; desk: DeskView; onDone: (view: DeskView) => void }) {
  const deactivating = desk.active
  const t = deactivating ? strings.desk.deactivateDialog : strings.desk.reactivateDialog
  const body = deactivating && isClosedState(project.state) ? strings.desk.deactivateDialog.closedBody : t.body
  const write = useDeskWrite({ onClosedRefused })

  const confirm = () =>
    write.send(
      () => updateDesk(project.id, desk.version, { active: !desk.active }),
      onDone,
      (_refusal, failure) => {
        if (!isStaleWrite(failure)) return false
        onStale()
        return true
      },
    )

  return (
    <ConfirmDialog
      title={t.title}
      tone={deactivating ? 'danger' : 'primary'}
      confirmLabel={t.confirm}
      busyLabel={t.busy}
      cancelLabel={t.cancel}
      closeLabel={strings.common.close}
      busy={write.busy}
      error={write.error}
      confirmDisabledReason={write.blocked ? strings.desk.errors.projectClosedChange : undefined}
      onConfirm={confirm}
      onCancel={onCancel}
      testIdPrefix="project-desk-toggle-dialog"
    >
      {body}
    </ConfirmDialog>
  )
}

type Dialog = 'activate' | 'toggle' | 'change' | 'title' | null

/**
 * DeskCard — the Service desk card of a project's page: its status and its default assignee (specs/20261221-service-desk
 * AC-1.1, AC-1.2, AC-1.4, AC-1.5, AC-1.6, AC-1.10, AC-1.11; design S1 to S4, F1 to F4, F9), and the title its guests see
 * (specs/20261221-service-desk-portal AC-10.2 to AC-10.6; design W5). The page reads the desk once
 * (`useDesk`, D-3) and hands it here; the page shows no card at all on an internal project (D-2, AC-1.4).
 *
 * What the card offers follows what the server will accept, and the server decides every write (AC-1.3): a holder of
 * manage-projects for the entity (the page's `canManage` for Activate, the desk's own `may.manage` for everything else,
 * G5) gets the controls; a reader gets none. On a closed or cancelled project (D32, D-9, D39) the enabled controls are
 * Deactivate and the guests' Remove; Reactivate, both Change buttons and Add guest are `aria-disabled` and described by the closed
 * note, so a manager learns why. A
 * project closed after the page loaded is learned from a 409 `project_not_open`: the dialog says so, and when it closes
 * the project and the desk are read again. The dialogs are siblings of the card, never inside a form (ADR 20261118).
 * The Guests section below them is `DeskGuests` (T11): the list, Add guest and Remove.
 */
export default function DeskCard({
  project,
  canManage,
  onProjectChanged,
}: {
  project: Project
  /** The page's `canManageEntity(project.entity)`: decides Activate; an existing desk follows its own `may.manage`. */
  canManage: boolean
  /** The project's state may have changed (a write was refused as closed): read the project again, in place. */
  onProjectChanged: () => void
}) {
  const t = strings.desk
  const desk = useDeskResource()
  const noteId = useId()
  const [dialog, setDialog] = useState<Dialog>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // An access email that did not leave stays said until dismissed, a later add, or that guest's removal (design W2). Held
  // here, not in the list, so reading the desk again does not drop it.
  const [unsent, setUnsent] = useState<{ guestId: string; message: string } | null>(null)
  const [stale, setStale] = useState(false)
  const [closedRefused, setClosedRefused] = useState(false)
  const [announce, setAnnounce] = useState(false)
  const [refocus, setRefocus] = useState(0)
  const [guestsFocus, setGuestsFocus] = useState(0)
  const statusHeadingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (refocus > 0) statusHeadingRef.current?.focus()
  }, [refocus])

  const view = desk.data
  const closed = isClosedState(project.state)

  const dialogClosed = () => {
    if (!closedRefused) return
    // A write was refused because the project closed meanwhile: read what changed, and say so (F9 step 4).
    setClosedRefused(false)
    setAnnounce(true)
    setRefocus((count) => count + 1)
    desk.retry()
    onProjectChanged()
  }
  const closeDialog = () => {
    setDialog(null)
    dialogClosed()
  }
  const written = (next: DeskView, message: string, focus = false) => {
    desk.replace(afterDeskWrite(view, next))
    setDialog(null)
    setSaved(message)
    setNotice(null)
    setStale(false)
    // After Activate the trigger is gone and the next thing to do is the list: focus the Guests heading (design § focus).
    if (focus) setGuestsFocus((count) => count + 1)
  }
  const savedGuests = (message: string | null) => {
    setSaved(message)
    setNotice(null)
    setStale(false)
  }
  const guestAdded = (entry: DeskEntry | null, accessEmail: AccessEmail | undefined) => {
    if (entry !== null && (accessEmail === 'failed' || accessEmail === 'skipped')) {
      setUnsent({ guestId: entry.guestId, message: t.accessEmail[accessEmail](entryLabel(entry)) })
      savedGuests(null)
      return
    }
    setUnsent(null)
    savedGuests(accessEmail === 'sent' ? t.saved.guestAddedSent : t.saved.guestAdded)
  }
  const guestRemoved = (guestId: string) => {
    setUnsent((current) => (current?.guestId === guestId ? null : current))
    savedGuests(t.saved.guestRemoved)
  }
  const handlers: DialogHandlers = {
    onClosedRefused: () => setClosedRefused(true),
    onStale: () => {
      setDialog(null)
      setStale(true)
    },
    onCancel: closeDialog,
  }

  let body: ReactNode
  if (desk.status === 'loading') {
    // The card loads on its own, the other cards do not wait: the page's `Loading` under the card's own test id.
    body = <Loading label={t.loading} rows={2} actions={1} testId="project-desk-loading" />
  } else if (desk.status === 'error') {
    body = (
      <LoadFailure
        error={desk.error}
        onRetry={desk.retry}
        testId="project-desk-load-error"
        denied={{ headingLevel: 4, focusOnMount: false, testId: 'project-desk-denied' }}
      />
    )
  } else if (view === null) {
    body = (
      <StatePanel
        headingLevel={4}
        title={t.none.title}
        focusOnMount={refocus > 0}
        testId="project-desk-none"
        action={
          canManage &&
          !closed && (
            <Button
              variant="secondary"
              aria-haspopup="dialog"
              onClick={() => setDialog('activate')}
              data-testid="project-desk-activate"
            >
              {t.activate}
            </Button>
          )
        }
      >
        {closed ? t.none.closed : canManage ? t.none.body : t.none.reader}
      </StatePanel>
    )
  } else {
    const mayManage = view.may.manage
    const assignee = view.defaultAssignee
    const assigneeName = assignee.name ?? strings.people.picker.noName
    const blocked = (action: () => void) => () => {
      // A control the project's state removes stays reachable so its reason can be read; pressing it does nothing (D-9).
      if (!closed) action()
    }
    const closedProps = closed ? ({ 'aria-disabled': true, 'aria-describedby': noteId } as const) : {}
    const sentence = view.active
      ? t.status.activeNote(formatDate(view.activatedAt))
      : t.status.inactiveNote(formatDate(view.deactivatedAt ?? view.activatedAt))
    const offBody = closed ? t.assignee.off.bodyClosed : mayManage ? t.assignee.off.body : t.assignee.off.bodyReader
    // No default title: a projects-api older than the title, which has nothing true to show.
    const { title = null, defaultTitle } = view
    body = (
      <div className="flex flex-col gap-4">
        <div data-testid="project-desk-status" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h4 ref={statusHeadingRef} tabIndex={-1} className="text-sm font-medium text-text">
              {t.status.title}
            </h4>
            {mayManage &&
              (view.active ? (
                <Button
                  size="sm"
                  aria-haspopup="dialog"
                  onClick={() => setDialog('toggle')}
                  data-testid="project-desk-toggle"
                >
                  {t.deactivate}
                </Button>
              ) : (
                <Button
                  size="sm"
                  aria-haspopup="dialog"
                  onClick={blocked(() => setDialog('toggle'))}
                  data-testid="project-desk-toggle"
                  {...closedProps}
                >
                  {t.reactivate}
                </Button>
              ))}
          </div>
          <p className="flex flex-wrap items-center gap-2 text-sm text-text">
            <DeskStatusBadge active={view.active} />
            <span>{sentence}</span>
          </p>
          {closed && (
            <Banner tone="info" live="off" id={noteId} data-testid="project-desk-closed-note">
              {view.active ? t.status.closedActiveNote : t.status.closedInactiveNote}
            </Banner>
          )}
        </div>
        <div data-testid="project-desk-assignee" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-medium text-text">{t.assignee.title}</h4>
            {mayManage && (
              <Button
                size="sm"
                aria-haspopup="dialog"
                aria-label={t.assignee.changeFor}
                onClick={blocked(() => setDialog('change'))}
                data-testid="project-desk-change"
                {...closedProps}
              >
                {t.assignee.change}
              </Button>
            )}
          </div>
          <p className="text-sm text-text">{assigneeName}</p>
          <p className="text-xs text-soft">{t.assignee.hint}</p>
          {assignee.onProject === false && (
            <Banner
              tone="warning"
              live="polite"
              title={t.assignee.off.title(assigneeName)}
              data-testid="project-desk-off-project"
              actions={
                mayManage &&
                !closed && (
                  <Button
                    size="sm"
                    aria-haspopup="dialog"
                    onClick={() => setDialog('change')}
                    data-testid="project-desk-off-choose"
                  >
                    {t.assignee.off.action}
                  </Button>
                )
              }
            >
              {offBody}
            </Banner>
          )}
          {assignee.onProject === null && (
            <Banner
              tone="warning"
              live="polite"
              title={t.assignee.unknown.title(assigneeName)}
              data-testid="project-desk-assignee-unknown"
              onRetry={desk.retry}
              retryLabel={strings.common.retry}
            >
              {t.assignee.unknown.body}
            </Banner>
          )}
        </div>
        {defaultTitle !== undefined && (
          <div data-testid="project-desk-title" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-medium text-text">{t.guestTitle.title}</h4>
              {mayManage && (
                <Button
                  size="sm"
                  aria-haspopup="dialog"
                  aria-label={t.guestTitle.changeFor}
                  onClick={blocked(() => setDialog('title'))}
                  data-testid="project-desk-title-change"
                  {...closedProps}
                >
                  {t.guestTitle.change}
                </Button>
              )}
            </div>
            <p className="text-sm wrap-anywhere text-text" data-testid="project-desk-title-value">
              {/* A title may hold characters that reverse the reading direction: isolated, they reverse nothing else. */}
              <bdi>{title ?? defaultTitle}</bdi>
            </p>
            {title === null && <p className="text-xs text-soft">{t.guestTitle.isDefault}</p>}
            <p className="text-xs text-soft">{view.active ? t.guestTitle.seen : t.guestTitle.unseen}</p>
          </div>
        )}
        <DeskGuests
          projectId={project.id}
          desk={view}
          replace={desk.replace}
          retry={desk.retry}
          closed={closed}
          closedNoteId={noteId}
          focusToken={guestsFocus}
          onAdded={guestAdded}
          onRemoved={guestRemoved}
          onClosedRefused={() => setClosedRefused(true)}
          onDialogClosed={dialogClosed}
        />
      </div>
    )
  }

  return (
    <>
      <Card title={t.title} data-testid="project-desk">
        <div className="flex flex-col gap-4">
          {saved && <Saved message={saved} onDismiss={() => setSaved(null)} testId="project-desk-saved" />}
          {unsent && (
            <Banner
              tone="warning"
              live="polite"
              data-testid="project-desk-access-email"
              onDismiss={() => setUnsent(null)}
              dismissLabel={strings.common.dismiss}
            >
              {unsent.message}
            </Banner>
          )}
          {notice && (
            <Banner
              tone="info"
              data-testid="project-desk-notice"
              onDismiss={() => setNotice(null)}
              dismissLabel={strings.common.dismiss}
            >
              {notice}
            </Banner>
          )}
          {stale && (
            <StaleWriteBanner
              testId="project-desk-stale-write"
              onReload={() => {
                setStale(false)
                desk.retry()
              }}
            />
          )}
          {body}
          <VisuallyHidden live data-testid="project-desk-announce">
            {announce && closed ? t.closed.announce : ''}
          </VisuallyHidden>
        </div>
      </Card>
      {dialog === 'activate' && (
        <ActivateDialog
          project={project}
          {...handlers}
          onDone={(next) => written(next, t.saved.activated, true)}
          onExists={() => {
            setDialog(null)
            setNotice(t.errors.exists)
            desk.retry()
          }}
        />
      )}
      {dialog === 'change' && view !== null && (
        <ChangeAssigneeDialog
          project={project}
          desk={view}
          {...handlers}
          onDone={(next) => written(next, t.saved.assignee)}
        />
      )}
      {dialog === 'title' && view?.defaultTitle !== undefined && (
        <TitleDialog
          project={project}
          desk={view}
          defaultTitle={view.defaultTitle}
          {...handlers}
          onDone={(next) => written(next, (next.title ?? null) === null ? t.saved.titleRemoved : t.saved.title)}
        />
      )}
      {dialog === 'toggle' && view !== null && (
        <ToggleDialog
          project={project}
          desk={view}
          {...handlers}
          onDone={(next) => written(next, next.active ? t.saved.reactivated : t.saved.deactivated)}
        />
      )}
    </>
  )
}

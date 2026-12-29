/**
 * S7, editing one's own open ticket. Nothing reaches the server before **Save changes**; what was typed stays
 * through every failure; and the save reads the ticket again, so that it writes over nobody unasked (D47).
 */
import { Banner, Button, ConfirmDialog, PageHeader } from '@operai/ui'
import { useDeferredFiles, type DeferredFile, type RichTextDoc } from '@operai/ui/rich-text'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { openDownload } from '../lib/download'
import { canonical, openedDoc } from '../lib/editTicket'
import { useLeaveGuard, useUnsavedWork } from '../lib/leaveGuard'
import { useStrings } from '../lib/localeContext'
import { descriptionTooLong, MAX_STORED_FILES } from '../lib/newTicket'
import { newMemory, saveTicket, wantedFiles, type Saved } from '../lib/saveTicket'
import { useScreenFocus } from '../lib/screens'
import { useKeepOnSessionEnd, useSession } from '../lib/session'
import { ACTIONS, type FieldProblem } from '../lib/ticketForm'
import { fileUrlPath, readFileUrl } from '../lib/tickets'
import type { PortalTicket } from '../lib/types'
import { TicketFields } from './TicketFields'

/** What is said above the buttons after a press that did not leave the form. */
type Outcome = Extract<Saved, { kind: 'blocked' | 'unconfirmed' | 'unconfigured' | 'too_many' }>

type Props = {
  deskId: string
  /** As it was when **Edit** was pressed. */
  ticket: PortalTicket
  back: ReactNode
  /** Leaves the form without a save. `reread`: the ticket may differ from the one shown; `seen`, if a newer one was read. */
  onClose: (reread: boolean, seen: PortalTicket | null) => void
  onSaved: (saved: Extract<Saved, { kind: 'saved' }>) => void
}

export function EditTicketForm({ deskId, ticket, back, onClose, onSaved }: Props) {
  const strings = useStrings()
  const t = strings.editTicket
  const { request, read: readSession } = useSession()
  const { confirm } = useLeaveGuard()

  // Fixed at the opening.
  const [start] = useState(() => {
    const opened = openedDoc(ticket.description, ticket.files)
    return {
      ...opened,
      base: { title: ticket.title, text: canonical(opened.doc), fileIds: ticket.files.map((file) => file.id) },
      files: ticket.files.map(({ id, kind, name, size, removable }): DeferredFile => ({
        id,
        kind,
        name,
        sizeBytes: size,
        removable,
      })),
    }
  })

  const [title, setTitle] = useState(ticket.title)
  const [doc, setDoc] = useState<RichTextDoc | null>(null)
  const files = useDeferredFiles(start.files)
  const [fieldProblem, setFieldProblem] = useState<FieldProblem | null>(null)
  const [focus, setFocus] = useState<{ on: FieldProblem } | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [saving, setSaving] = useState(false)
  const [asking, setAsking] = useState<((anyway: boolean) => void) | null>(null)

  const [downloadFailed, setDownloadFailed] = useState<string | null>(null)
  const submit = useRef<HTMLButtonElement>(null)
  const memory = useRef(newMemory())
  const running = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const heading = useRef<HTMLHeadingElement>(null)
  useScreenFocus(`edit:${ticket.id}`, heading)

  const dirty =
    title !== ticket.title ||
    (doc !== null && canonical(doc) !== start.base.text) ||
    files.pending.length > 0 ||
    files.removed.length > 0
  useKeepOnSessionEnd(dirty)
  useUnsavedWork(dirty)

  const blocked = outcome?.kind === 'blocked'
  const reasonId = useId()

  const refuseAt = (problem: FieldProblem) => {
    setFieldProblem(problem)
    setFocus({ on: problem })
  }

  /** True when an earlier press may have written something. */
  const wrote = () => {
    const { added, removed, titles, texts } = memory.current
    return added.size + removed.size + titles.size + texts.size > 0
  }

  const cancel = async () => {
    if (dirty && !(await confirm())) return
    // A save still on its way may write after this: the ticket is read again.
    onClose(running.current || wrote(), null)
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (running.current || blocked) return
    setOutcome(null)
    setFieldProblem(null)
    if (!title.trim()) return refuseAt('title')
    if (doc && descriptionTooLong(doc)) return refuseAt('description_long')
    const form = { title, doc, pending: files.pending, removed: files.removed }
    // A picture brought back by undo can pass the check made when it was chosen.
    const kept = files.files.filter((file) => !file.local).length
    if (kept + wantedFiles(form).length > MAX_STORED_FILES) return refuseAt('too_many_files')

    running.current = true
    setSaving(true)
    try {
      const result = await saveTicket({
        deskId,
        ticketId: ticket.id,
        request,
        opened: start.base,
        form,
        memory: memory.current,
        confirmOverwrite: () => new Promise((resolve) => setAsking(() => resolve)),
        wanted: () => alive.current,
      })
      if (!alive.current) return
      if (result.kind === 'saved') onSaved(result)
      else if (result.kind === 'nothing') onClose(wrote(), null)
      else if (result.kind === 'field') refuseAt(result.field)
      else if (result.kind !== 'kept' && result.kind !== 'gone') {
        setOutcome(result)
        // The desk says whether it takes changes: ask again.
        if (result.kind === 'blocked' && result.code === 'project_not_open') void readSession()
      }
    } finally {
      running.current = false
      if (alive.current) setSaving(false)
    }
  }

  const answer = (anyway: boolean) => {
    asking?.(anyway)
    setAsking(null)
  }

  const download = async ({ id, name }: DeferredFile) => {
    setDownloadFailed(null)
    try {
      const url = readFileUrl(await request(fileUrlPath(deskId, ticket.id, id)))
      // The answer of a page the guest has left starts nothing.
      if (alive.current) openDownload(url)
    } catch {
      if (alive.current) setDownloadFailed(name)
    }
  }

  const why = (refused: Extract<Outcome, { kind: 'blocked' }>) =>
    refused.code === 'ticket_not_found'
      ? strings.tickets.notAvailable
      : refused.code === 'owner_only'
        ? strings.tickets.why.onlyOwner
        : refused.code === 'project_not_open'
          ? strings.tickets.why.closed
          : refused.ticket?.state === 'done'
            ? strings.tickets.why.done
            : strings.tickets.why.started

  return (
    <div className="flex flex-col gap-4">
      <PageHeader back={back} title={t.heading} headingRef={heading} focusableHeading />
      {start.stripped && <Banner tone="info">{t.picturesRemoved}</Banner>}
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void save(event)}>
        <TicketFields
          testIdPrefix="edit-ticket"
          busy={saving}
          submit={submit}
          title={title}
          onTitle={(next) => {
            setTitle(next)
            if (fieldProblem === 'title') setFieldProblem(null)
          }}
          initialDoc={start.doc}
          doc={doc ?? start.doc}
          onDoc={(next) => {
            setDoc(next)
            setFieldProblem((current) => (current === 'title' ? current : null))
          }}
          files={files}
          stored={files.files.filter((file) => !file.local).length}
          max={MAX_STORED_FILES}
          pendingLabel={t.pending}
          problem={fieldProblem}
          focus={focus}
          resolveStoredUrl={async (fileId) => readFileUrl(await request(fileUrlPath(deskId, ticket.id, fileId)))}
          onDownload={(file) => void download(file)}
        />
        {downloadFailed && (
          <Banner tone="danger">
            <span className="wrap-anywhere">{strings.tickets.files.downloadFailed(downloadFailed)}</span>
          </Banner>
        )}

        {outcome && (
          <div id={reasonId}>
            {outcome.kind === 'blocked' ? (
              <Banner
                tone="warning"
                actions={
                  <Button variant="secondary" size="sm" onClick={() => onClose(true, outcome.ticket)}>
                    {t.showTicket}
                  </Button>
                }
              >
                <p>{outcome.added.length + outcome.removed.length > 0 ? t.partlyNotSaved : t.notSaved}</p>
                <p>{why(outcome)}</p>
                {outcome.removed.length > 0 && (
                  <p className="wrap-anywhere">{t.alreadyRemoved(outcome.removed.join(', '))}</p>
                )}
                {outcome.added.length > 0 && (
                  <p className="wrap-anywhere">{t.alreadyAdded(outcome.added.join(', '))}</p>
                )}
              </Banner>
            ) : outcome.kind === 'unconfigured' ? (
              <Banner tone="warning">{t.unconfigured}</Banner>
            ) : outcome.kind === 'too_many' ? (
              <Banner tone="warning">{t.tooMany(outcome.minutes)}</Banner>
            ) : (
              <Banner tone="danger">{t.unconfirmed}</Banner>
            )}
          </div>
        )}

        <p className="text-soft">{strings.newTicket.readers}</p>
        <div className={ACTIONS}>
          <Button
            ref={submit}
            type="submit"
            variant="primary"
            busy={saving}
            aria-disabled={blocked || undefined}
            aria-describedby={blocked ? reasonId : undefined}
          >
            {saving ? t.saving : t.save}
          </Button>
          <Button variant="secondary" onClick={() => void cancel()}>
            {strings.newTicket.cancel}
          </Button>
        </div>
      </form>
      {asking && (
        <ConfirmDialog
          title={t.changedTitle}
          confirmLabel={t.saveAnyway}
          busyLabel={t.saveAnyway}
          cancelLabel={strings.newTicket.keepEditing}
          closeLabel={strings.newTicket.close}
          busy={false}
          error={null}
          onCancel={() => answer(false)}
          onConfirm={() => answer(true)}
        >
          {t.changedBody}
        </ConfirmDialog>
      )}
    </div>
  )
}

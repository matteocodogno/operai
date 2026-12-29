/**
 * S6, the new ticket form. Three things hold it together: nothing the guest wrote is lost to a failure; one form
 * makes one ticket however often it is sent, because its ids are drawn once (R-G4); and a file that will not be
 * sent is named.
 */
import { Banner, Button } from '@operai/ui'
import { isEmptyRichText, useDeferredFiles, type DeferredFile, type RichTextDoc } from '@operai/ui/rich-text'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ApiError } from '../lib/api'
import { useUnsavedWork } from '../lib/leaveGuard'
import { useStrings } from '../lib/localeContext'
import { declarationOf, descriptionTooLong, draftOf, MAX_FILES } from '../lib/newTicket'
import { useKeepOnSessionEnd, useSession } from '../lib/session'
import { isRefusedWith, readTicket, ticketPath } from '../lib/tickets'
import { ACTIONS, fieldOf, type FieldProblem } from '../lib/ticketForm'
import { newTicketPath, readCreated } from '../lib/ticketWrites'
import type { ChosenFile, PortalDesk, PortalTicket, Upload } from '../lib/types'
import { uploadsKey, useUploadStore } from '../lib/uploads'
import { TicketFields } from './TicketFields'

/** A new ticket has no stored files. Stable, as `useDeferredFiles` asks. */
const NONE: readonly DeferredFile[] = []
const noStoredPicture = () => Promise.reject<string>(new Error('nothing stored yet'))

/** What happened to the last send, kept as a code so that a language switch retranslates it. */
type Outcome =
  | { kind: 'unconfirmed' | 'storage' | 'closed' | 'unconfigured' | 'not_sent' }
  | { kind: 'too_many'; minutes: number | null }
  | { kind: 'taken'; ticket: PortalTicket; files: ChosenFile[] }

/** Null: the page says it elsewhere (the session or the desk is gone). */
function outcomeOf(error: unknown): Outcome | null {
  if (!(error instanceof ApiError)) return { kind: 'unconfirmed' }
  const { status, code, retryAfterSeconds: wait } = error
  if (status === 401 || code === 'no_desk' || code === 'desk_not_found') return null
  if (status === 429) {
    return { kind: 'too_many', minutes: wait === undefined ? null : Math.max(1, Math.ceil(wait / 60)) }
  }
  if (code === 'storage_unavailable' || code === 'storage_unconfigured') return { kind: 'storage' }
  if (code === 'project_not_open') return { kind: 'closed' }
  if (code === 'desk_unconfigured') return { kind: 'unconfigured' }
  return { kind: 'unconfirmed' }
}

/** True when the refusal means this request wrote nothing. */
const wroteNothing = (error: unknown) =>
  error instanceof ApiError &&
  error.code !== 'id_taken' &&
  ((error.status >= 400 && error.status < 500) ||
    ['storage_unavailable', 'storage_unconfigured', 'desk_unconfigured'].includes(error.code))

const newIds = () => ({ ticket: crypto.randomUUID(), files: new Map<string, string>() })

export function NewTicketForm({ desk }: { desk: PortalDesk }) {
  const strings = useStrings()
  const t = strings.newTicket
  const { request, read: readSession, state: session } = useSession()
  const email = session.status === 'signed_in' ? session.me.email : ''
  const store = useUploadStore()
  const navigate = useNavigate()

  const [title, setTitle] = useState('')
  const [doc, setDoc] = useState<RichTextDoc | null>(null)
  const files = useDeferredFiles(NONE)
  const [fieldProblem, setFieldProblem] = useState<FieldProblem | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [sending, setSending] = useState(false)
  const [focus, setFocus] = useState<{ on: FieldProblem } | null>(null)

  const submit = useRef<HTMLButtonElement>(null)
  const ids = useRef(newIds())
  /** The first send that may have written: what `id_taken` is compared with. */
  const firstSent = useRef<{ signature: string; files: ChosenFile[] } | null>(null)
  const running = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const dirty = title !== '' || !isEmptyRichText(doc) || files.pending.length > 0
  useKeepOnSessionEnd(dirty)
  useUnsavedWork(dirty)

  const closed = !desk.acceptsTickets || outcome?.kind === 'closed'
  const taken = outcome?.kind === 'taken'
  const blocked = closed || taken
  const reasonId = useId()

  const fileId = (localId: string) => {
    const known = ids.current.files.get(localId)
    if (known) return known
    const drawn = crypto.randomUUID()
    ids.current.files.set(localId, drawn)
    return drawn
  }

  const refuseAt = (problem: FieldProblem) => {
    setFieldProblem(problem)
    setFocus({ on: problem })
  }

  /** The ticket exists: its missing files are sent from its own page. */
  const open = (ticket: PortalTicket, chosen: ChosenFile[], links: Upload[], notice: 'sent' | 'already' | null) => {
    store.created(uploadsKey(email, desk.id, ticket.id), {
      deskId: desk.id,
      ticketId: ticket.id,
      request,
      files: chosen.filter((file) => !ticket.files.some((stored) => stored.id === file.fileId)),
      links,
      notice,
    })
    void navigate({
      to: '/d/$deskId/t/$ticketId',
      params: { deskId: desk.id, ticketId: ticket.id },
      ignoreBlocker: true,
    })
  }

  /** The id is in use (R-G4): a ticket of this form that was already sent, or not. */
  const settleTaken = async (ticketId: string, signature: string) => {
    let found: PortalTicket | null = null
    try {
      found = readTicket(await request(ticketPath(desk.id, ticketId)), ticketId)
    } catch (error) {
      if (!isRefusedWith(error, 'ticket_not_found')) {
        if (alive.current) setOutcome(outcomeOf(error) && { kind: 'unconfirmed' })
        return
      }
    }
    if (!alive.current) return
    const first = firstSent.current
    if (!found?.mine || !first) {
      ids.current = newIds()
      firstSent.current = null
      setOutcome({ kind: 'not_sent' })
    } else if (first.signature === signature) {
      open(found, first.files, [], 'already')
    } else {
      setOutcome({ kind: 'taken', ticket: found, files: first.files })
    }
  }

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (running.current || blocked) return
    setOutcome(null)
    setFieldProblem(null)
    const trimmed = title.trim()
    if (!trimmed) return refuseAt('title')
    const draft = draftOf(doc, files.files, fileId)
    if (draft.description && descriptionTooLong(draft.description)) return refuseAt('description_long')
    // A picture brought back by undo can pass the check made when it was chosen.
    if (draft.files.length > MAX_FILES) return refuseAt('too_many_files')

    const ticketId = ids.current.ticket
    const body = {
      ticketId,
      title: trimmed,
      ...(draft.description && { description: draft.description }),
      ...(draft.files.length > 0 && { files: draft.files.map(declarationOf) }),
    }
    const signature = JSON.stringify(body)
    const first = firstSent.current === null
    if (first) firstSent.current = { signature, files: draft.files }
    running.current = true
    setSending(true)
    try {
      const created = readCreated(await request(newTicketPath(desk.id), { method: 'POST', body }), ticketId)
      // A guest who chose to leave is not led back.
      if (alive.current) open(created.ticket, draft.files, created.uploads, 'sent')
    } catch (error) {
      if (first && wroteNothing(error)) firstSent.current = null
      if (!alive.current) return
      if (error instanceof ApiError && error.code === 'id_taken') {
        await settleTaken(ticketId, signature)
      } else {
        const found = error instanceof ApiError ? fieldOf(error) : null
        // On a new ticket there is no picture to remove: the text was refused.
        const at = found === 'picture_gone' ? 'description' : found
        if (at) refuseAt(at)
        else setOutcome(outcomeOf(error))
        if (error instanceof ApiError && error.code === 'project_not_open') void readSession()
      }
    } finally {
      running.current = false
      if (alive.current) setSending(false)
    }
  }

  // Opened on a closed desk: no form. One that closes under a typed form keeps it, so the text can be copied.
  if (!desk.acceptsTickets && !dirty) return <Banner tone="info">{strings.tickets.closedDesk}</Banner>

  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void send(event)}>
      <TicketFields
        testIdPrefix="new-ticket"
        busy={sending}
        submit={submit}
        title={title}
        onTitle={(next) => {
          setTitle(next)
          if (fieldProblem === 'title') setFieldProblem(null)
        }}
        initialDoc={null}
        doc={doc}
        onDoc={(next) => {
          setDoc(next)
          setFieldProblem((current) => (current === 'title' ? current : null))
        }}
        files={files}
        stored={0}
        max={MAX_FILES}
        pendingLabel={t.attachments.pending}
        problem={fieldProblem}
        focus={focus}
        resolveStoredUrl={noStoredPicture}
        onDownload={() => {}}
      />

      {(closed || outcome) && (
        <div id={reasonId}>
          {closed ? (
            <Banner tone="warning">{t.closed}</Banner>
          ) : outcome?.kind === 'taken' ? (
            <Banner
              tone="info"
              actions={
                <Button variant="secondary" size="sm" onClick={() => open(outcome.ticket, outcome.files, [], null)}>
                  {t.openTicket}
                </Button>
              }
            >
              {t.alreadySentChanged}
            </Banner>
          ) : outcome?.kind === 'too_many' ? (
            <Banner tone="warning">{t.tooMany(outcome.minutes)}</Banner>
          ) : outcome?.kind === 'unconfigured' ? (
            <Banner tone="warning">{t.unconfigured}</Banner>
          ) : outcome?.kind === 'storage' ? (
            <Banner tone="danger">{t.storageDown}</Banner>
          ) : outcome?.kind === 'not_sent' ? (
            <Banner tone="danger">{t.notSent}</Banner>
          ) : (
            <Banner tone="danger">{t.unconfirmed}</Banner>
          )}
        </div>
      )}

      <p className="text-soft">{t.readers}</p>
      <div className={ACTIONS}>
        <Button
          ref={submit}
          type="submit"
          variant="primary"
          busy={sending}
          aria-disabled={blocked || undefined}
          aria-describedby={blocked ? reasonId : undefined}
        >
          {sending ? t.sending : t.send}
        </Button>
        <Button variant="secondary" onClick={() => void navigate({ to: '/d/$deskId', params: { deskId: desk.id } })}>
          {t.cancel}
        </Button>
      </div>
    </form>
  )
}

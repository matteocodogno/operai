/**
 * One press of **Save changes** (design § S7): read the ticket again, ask before writing over someone else's change,
 * remove and upload the files, then send only what the guest changed. What an attempt did is remembered, so that
 * the next one neither does it twice nor takes it for a colleague's work.
 */
import { imageFileIds, isLocalFileId, mapImageFileIds, type DeferredFile, type RichTextDoc } from '@operai/ui/rich-text'
import { ApiError } from './api'
import { canonical, changedMeanwhile, openedDoc, refusalOf, textToSend, type Opened } from './editTicket'
import { declarationOf } from './newTicket'
import type { Session } from './session'
import { fieldOf, type FieldProblem } from './ticketForm'
import { readTicket, ticketPath } from './tickets'
import { filePath, filesPath, fileStepPath, postToBucket, readUpload } from './ticketWrites'
import type { PortalTicket } from './types'

/** A file this form declared. `done`: the ticket holds it. */
type Sent = { fileId: string; name: string; kind: DeferredFile['kind']; done: boolean }

export type Memory = {
  /** What a PATCH may have written: a title or text in here is this form's doing, and is sent again. */
  titles: Set<string>
  texts: Set<string>
  /** Chosen files by their id in the browser. */
  sent: Map<string, Sent>
  added: Set<string>
  removed: Set<string>
  removedNames: Map<string, string>
}

export const newMemory = (): Memory => ({
  titles: new Set(),
  texts: new Set(),
  sent: new Map(),
  added: new Set(),
  removed: new Set(),
  removedNames: new Map(),
})

export type Form = {
  title: string
  /** Null until the guest touches the text: what was opened then stays as it is. */
  doc: RichTextDoc | null
  pending: readonly DeferredFile[]
  removed: readonly DeferredFile[]
}

export type Refusal = 'ticket_not_open' | 'project_not_open' | 'owner_only' | 'ticket_not_found'

export type Why = { kind: 'rate'; minutes: number | null } | { kind: 'full' } | { kind: 'storage' }

export type Saved =
  /** Nothing differs: no write was made. */
  | { kind: 'nothing' }
  | { kind: 'saved'; ticket: PortalTicket | null; failed: string[]; why: Why | null }
  /** The guest chose to go on editing. */
  | { kind: 'kept' }
  /** The session or the desk is gone, or the form is: another part of the page says so. */
  | { kind: 'gone' }
  | { kind: 'blocked'; code: Refusal; ticket: PortalTicket | null; added: string[]; removed: string[] }
  | { kind: 'field'; field: FieldProblem }
  | { kind: 'unconfirmed' | 'unconfigured' }
  | { kind: 'too_many'; minutes: number | null }

export type Save = {
  deskId: string
  ticketId: string
  request: Session['request']
  /** The ticket as the form opened it. */
  opened: Opened
  form: Form
  memory: Memory
  /** Asks the guest about someone else's change: true to save anyway. */
  confirmOverwrite: () => Promise<boolean>
  /** False once the form is left: nothing more is written. */
  wanted: () => boolean
}

const REFUSALS: readonly string[] = ['ticket_not_open', 'project_not_open', 'owner_only', 'ticket_not_found']

const gone = (error: ApiError) => error.status === 401 || error.code === 'no_desk' || error.code === 'desk_not_found'

const refused = (error: unknown): error is ApiError & { code: Refusal } =>
  error instanceof ApiError && REFUSALS.includes(error.code)

const minutes = ({ retryAfterSeconds: wait }: ApiError) =>
  wait === undefined ? null : Math.max(1, Math.ceil(wait / 60))

/** A failure after which no further file would be taken either. */
function noMoreFiles(error: unknown): Why | null {
  if (!(error instanceof ApiError)) return null
  if (error.status === 429) return { kind: 'rate', minutes: minutes(error) }
  if (error.code === 'too_many_files') return { kind: 'full' }
  if (error.code === 'storage_unavailable' || error.code === 'storage_unconfigured') return { kind: 'storage' }
  return null
}

/** The text with each chosen picture under its stored id; one that is not stored is taken out. */
const withStoredIds = (doc: RichTextDoc | null, idOf: (localId: string) => string | undefined) =>
  textToSend(doc && mapImageFileIds(doc, (id) => (isLocalFileId(id) ? (idOf(id) ?? null) : id)))

/** The files the save would upload: attachments, and the pictures still in the text. */
export function wantedFiles({ doc, pending }: Pick<Form, 'doc' | 'pending'>) {
  const inText = new Set(imageFileIds(doc))
  return pending.filter((file) => file.kind === 'attachment' || inText.has(file.id))
}

/** How a failure that stopped the save is told. */
function notWritten(error: unknown): Saved {
  if (error instanceof ApiError && error.code === 'desk_unconfigured') return { kind: 'unconfigured' }
  if (error instanceof ApiError && error.status === 429) return { kind: 'too_many', minutes: minutes(error) }
  return { kind: 'unconfirmed' }
}

export async function saveTicket(save: Save): Promise<Saved> {
  const { deskId, ticketId, request, opened, form, memory, wanted } = save
  const title = form.title.trim()
  const wantedNow = wantedFiles(form)
  const keep = new Set(wantedNow.map((file) => file.id))
  const titleChanged = () => title !== opened.title || memory.titles.size > 0
  const textChanged = form.doc !== null && (canonical(form.doc) !== opened.text || memory.texts.size > 0)
  // Stored by an earlier attempt, then removed from the form: taken away again. A picture left out of the text is
  // not listed anywhere and the server clears it.
  const orphans = () =>
    [...memory.sent].filter(([localId, file]) => file.done && file.kind === 'attachment' && !keep.has(localId))

  if (!titleChanged() && !textChanged && !wantedNow.length && !form.removed.length && !orphans().length) {
    return { kind: 'nothing' }
  }

  const read = async () => readTicket(await request(ticketPath(deskId, ticketId)), ticketId)
  // A picture that arrived shows nowhere until the text names it, so only attachments are told.
  const done = () => ({
    added: [...memory.sent.values()].filter((file) => file.done && file.kind === 'attachment').map((file) => file.name),
    removed: [...memory.removedNames.values()],
  })
  const blocked = (code: Refusal, ticket: PortalTicket | null = null): Saved => ({
    kind: 'blocked',
    code,
    ticket,
    ...done(),
  })
  /** The end of the save at a failure that no later step survives, or null. */
  const fatal = (error: unknown): Saved | null => {
    if (error instanceof ApiError && gone(error)) return { kind: 'gone' }
    return refused(error) ? blocked(error.code) : null
  }

  let fresh: PortalTicket
  try {
    fresh = await read()
  } catch (error) {
    // Nothing was written yet.
    return fatal(error) ?? notWritten(error)
  }
  if (!wanted()) return { kind: 'gone' }

  // What an unanswered step really did is read off the ticket.
  const present = new Set(fresh.files.map((file) => file.id))
  for (const [localId, file] of memory.sent) {
    if (present.has(file.fileId)) file.done = true
    else memory.sent.delete(localId)
  }
  const storedId = (localId: string) => {
    const file = memory.sent.get(localId)
    return file?.done ? file.fileId : undefined
  }
  const textNow = () => withStoredIds(form.doc, (id) => storedId(id) ?? (keep.has(id) ? id : undefined))
  const removals = () => [
    ...form.removed.map((file) => ({ id: file.id, name: file.name })),
    ...orphans().map(([, file]) => ({ id: file.fileId, name: file.name })),
  ]

  const refusal = refusalOf(fresh)
  if (refusal) {
    // An earlier save whose answer was lost may have done everything: then nothing was lost.
    const held =
      (!titleChanged() || fresh.title === title) &&
      (!textChanged || canonical(openedDoc(fresh.description, fresh.files).doc) === canonical(textNow())) &&
      wantedNow.every((file) => storedId(file.id)) &&
      removals().every((file) => !present.has(file.id))
    return held ? { kind: 'saved', ticket: fresh, failed: [], why: null } : blocked(refusal, fresh)
  }

  const mine = {
    titles: new Set([...memory.titles, title]),
    texts: new Set([...memory.texts, ...(textChanged ? [canonical(textNow())] : [])]),
    added: memory.added,
    removed: new Set([...memory.removed, ...form.removed.map((file) => file.id)]),
  }
  if (changedMeanwhile(opened, fresh, mine)) {
    const anyway = await save.confirmOverwrite()
    if (!wanted()) return { kind: 'gone' }
    if (!anyway) return { kind: 'kept' }
  }

  const failed: string[] = []
  let why: Why | null = null

  for (const { id, name } of removals()) {
    if (present.has(id)) {
      memory.removed.add(id)
      try {
        await request(filePath(deskId, ticketId, id), { method: 'DELETE' })
        memory.removedNames.set(id, name)
      } catch (error) {
        // A file that is not there any more counts as removed.
        if (error instanceof ApiError && error.code === 'file_not_found') memory.removedNames.set(id, name)
        else {
          const end = fatal(error)
          if (end) return end
          failed.push(name)
          why ??= noMoreFiles(error)
        }
      }
    }
    if (!wanted()) return { kind: 'gone' }
  }

  let full: Why | null = null
  for (const entry of wantedNow) {
    if (storedId(entry.id)) continue
    const { file } = entry.local!
    if (full) {
      failed.push(file.name)
      continue
    }
    const fileId = crypto.randomUUID()
    const sent: Sent = { fileId, name: file.name, kind: entry.kind, done: false }
    memory.added.add(fileId)
    memory.sent.set(entry.id, sent)
    try {
      const declared = declarationOf({
        fileId,
        kind: entry.kind,
        name: file.name,
        type: file.type,
        size: file.size,
        file,
      })
      const link = readUpload(await request(filesPath(deskId, ticketId), { method: 'POST', body: declared }))
      if (!wanted()) return { kind: 'gone' }
      await postToBucket(link, file)
      if (!wanted()) return { kind: 'gone' }
      try {
        await request(fileStepPath(deskId, ticketId, fileId, 'confirm'), { method: 'POST' })
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'already_stored')) throw error
      }
      sent.done = true
    } catch (error) {
      const end = fatal(error)
      if (end) return end
      failed.push(file.name)
      full = noMoreFiles(error)
      why = full ?? why
    }
    if (!wanted()) return { kind: 'gone' }
  }

  const text = withStoredIds(form.doc, storedId)
  const sentTitle = titleChanged() ? title : undefined
  const sentText = textChanged && (canonical(text) !== opened.text || memory.texts.size > 0) ? text : undefined
  let patched: PortalTicket | null = null
  if (sentTitle !== undefined || sentText) {
    try {
      const body = { ...(sentTitle !== undefined && { title: sentTitle }), ...(sentText && { description: sentText }) }
      const answer = await request(ticketPath(deskId, ticketId), { method: 'PATCH', body })
      try {
        patched = readTicket(answer, ticketId)
      } catch {
        // Saved; the page reads the ticket again anyway.
      }
    } catch (error) {
      const end = fatal(error)
      if (end) return end
      const problem = error instanceof ApiError ? error : null
      const field = problem && fieldOf(problem)
      // A refusal of the request wrote nothing: it is not this form's doing if the ticket says the same later.
      const nothingWritten =
        problem && ((problem.status >= 400 && problem.status < 500) || problem.code === 'desk_unconfigured')
      if (!nothingWritten) {
        if (sentTitle !== undefined) memory.titles.add(sentTitle)
        if (sentText) memory.texts.add(canonical(sentText))
      }
      return field ? { kind: 'field', field } : notWritten(error)
    }
  }
  return { kind: 'saved', ticket: patched, failed, why }
}

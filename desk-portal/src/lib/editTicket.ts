/**
 * The rules of editing one's own ticket (design § S7, D47). The text the guest is given to edit, what of it is sent
 * back, and whether the ticket read again holds someone else's change. Nothing here asks the server anything.
 */
import { imageFileIds, mapImageFileIds, type RichTextDoc } from '@operai/ui/rich-text'
import { pruned } from './newTicket'
import type { PortalFile, PortalTicket } from './types'

/**
 * The attributes the editor writes on every such node. Left out, the editor would fill in its own defaults, and its
 * default heading level is one the server refuses.
 */
function completed(type: string, attrs: RichTextDoc['attrs']): RichTextDoc['attrs'] {
  if (type === 'heading') return { level: 3 }
  if (type === 'orderedList') return { start: attrs?.['start'] ?? 1, type: null }
  if (type === 'codeBlock') return { language: null }
  return attrs
}

/** The node as the editor can hold it: a node it does not know would make it open empty. */
function editable(node: RichTextDoc): RichTextDoc[] {
  if (node.type === 'text') return node.text ? [node] : []
  const content = node.content?.flatMap(editable)
  if (node.type === 'unknown') return content ?? []
  const attrs = completed(node.type ?? '', node.attrs)
  return [{ ...node, ...(attrs && { attrs }), ...(content && { content }) }]
}

export const editableDoc = (doc: RichTextDoc): RichTextDoc => editable(doc)[0]!

/**
 * The description as the form opens with it. A picture that is not among the ticket's files never arrived, and the
 * text that names it could not be saved: it is taken out, and the guest is told (R-B4).
 */
export function openedDoc(
  description: RichTextDoc | null,
  files: readonly PortalFile[],
): { doc: RichTextDoc | null; stripped: boolean } {
  if (!description) return { doc: null, stripped: false }
  const pictures = new Set(files.filter((file) => file.kind === 'image').map((file) => file.id))
  const doc = editableDoc(description)
  const stripped = imageFileIds(doc).some((id) => !pictures.has(id))
  if (!stripped) return { doc, stripped }
  return { doc: pruned(mapImageFileIds(doc, (id) => (pictures.has(id) ? id : null))), stripped }
}

/** Attributes that are there say something; absent, `null` and a list's start of 1 all say the same. */
function plain(node: RichTextDoc): unknown {
  if (node.type === 'text') {
    return [node.text, (node.marks ?? []).map((mark) => mark.type).sort()]
  }
  const attrs = Object.entries(node.attrs ?? {})
    .filter(([name, value]) => value !== null && value !== undefined && !(name === 'start' && value === 1))
    .filter(([name]) => !(node.type === 'heading' && name === 'level') && name !== 'language' && name !== 'type')
    .sort(([a], [b]) => a.localeCompare(b))
  return [node.type, attrs, merged(node.content ?? []).map(plain)]
}

/** Two runs of text with the same marks are one run. */
function merged(nodes: RichTextDoc[]): RichTextDoc[] {
  const marks = (node: RichTextDoc) =>
    (node.marks ?? [])
      .map((mark) => mark.type)
      .sort()
      .join()
  return nodes.reduce<RichTextDoc[]>((out, node) => {
    const last = out.at(-1)
    if (node.type === 'text' && last?.type === 'text' && marks(last) === marks(node)) {
      out[out.length - 1] = { ...last, text: `${last.text}${node.text}` }
    } else out.push(node)
    return out
  }, [])
}

/**
 * A text's content as one string, to tell two apart. The empty paragraphs at its end are not counted: the editor adds
 * one by itself after a picture or a list, and an empty text is one of them.
 */
export function canonical(doc: RichTextDoc | null): string {
  const blocks = [...(doc?.content ?? [])]
  while (blocks.at(-1)?.type === 'paragraph' && !blocks.at(-1)?.content?.length) blocks.pop()
  return blocks.length ? JSON.stringify(blocks.map(plain)) : ''
}

/**
 * What an edit sends as the description: without the containers a removed picture left empty, and with one empty
 * paragraph when nothing is left, since leaving the member out would keep the old text (R-T4).
 */
export function textToSend(doc: RichTextDoc | null): RichTextDoc {
  const content = (doc && pruned(doc))?.content ?? []
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

/** Why a ticket read again takes no change from this guest, in the server's words, or null. */
export function refusalOf(ticket: PortalTicket): 'ticket_not_open' | 'owner_only' | 'project_not_open' | null {
  if (ticket.editable) return null
  if (ticket.state !== 'open') return 'ticket_not_open'
  return ticket.mine ? 'project_not_open' : 'owner_only'
}

/** The ticket as the form was opened. `text` is `canonical` of the text it opened with. */
export type Opened = { title: string; text: string; fileIds: string[] }

/**
 * What is this form's doing: the titles and texts it is saving or has sent (a save whose answer was lost may have
 * written them), and the files it uploaded or removed.
 */
export type Mine = { titles: Set<string>; texts: Set<string>; added: Set<string>; removed: Set<string> }

/** True when the ticket, read again, holds something neither the guest saw on opening nor this form did (D47). */
export function changedMeanwhile(opened: Opened, fresh: PortalTicket, mine: Mine): boolean {
  if (fresh.title !== opened.title && !mine.titles.has(fresh.title)) return true
  const text = canonical(openedDoc(fresh.description, fresh.files).doc)
  if (text !== opened.text && !mine.texts.has(text)) return true
  const now = new Set(fresh.files.map((file) => file.id))
  const before = new Set(opened.fileIds)
  return (
    [...now].some((id) => !before.has(id) && !mine.added.has(id)) ||
    [...before].some((id) => !now.has(id) && !mine.removed.has(id))
  )
}

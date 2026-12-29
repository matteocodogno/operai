/**
 * What a new ticket sends, and the checks made before it is sent. The rules are activities-api's (its closed
 * description schema and its file policy), mirrored so that a refusal is rare and names the file; the server stays
 * the authority.
 */
import {
  imageFileIds,
  isEmptyRichText,
  isLocalFileId,
  mapImageFileIds,
  type DeferredFile,
  type RichTextDoc,
} from '@operai/ui/rich-text'
import type { ChosenFile, FileDecl } from './types'

export const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const ATTACHMENT_TYPES: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  ...IMAGE_TYPES,
]
export const IMAGE_ACCEPT = IMAGE_TYPES.join(',')
export const ATTACHMENT_ACCEPT = ATTACHMENT_TYPES.join(',')

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
/** Files of one creation. */
export const MAX_FILES = 10
/** What a ticket holds at most, once it exists. */
export const MAX_STORED_FILES = 20
export const MAX_TITLE = 200
const MAX_DESCRIPTION_BYTES = 128 * 1024

/** What is declared of a chosen file: its bytes go to the bucket, not to projects-api. */
export const declarationOf = ({ fileId, kind, name, type, size }: ChosenFile): FileDecl => ({
  fileId,
  kind,
  name,
  type,
  size,
})

/** Why a chosen file cannot be kept, or null. */
export function fileProblem(file: File, kind: DeferredFile['kind']): 'type' | 'size' | null {
  const [types, max] = kind === 'image' ? [IMAGE_TYPES, MAX_IMAGE_BYTES] : [ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES]
  if (!types.includes(file.type)) return 'type'
  return file.size > max ? 'size' : null
}

export const descriptionTooLong = (doc: RichTextDoc) =>
  new TextEncoder().encode(JSON.stringify(doc)).length > MAX_DESCRIPTION_BYTES

/** Kinds of node that are refused when they hold nothing: what a removed picture can leave behind. */
const CONTAINERS = ['blockquote', 'bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem']

/** The node without the containers that are empty, or null when it is one itself. */
export function pruned(node: RichTextDoc): RichTextDoc | null {
  const content = node.content?.map(pruned).filter((child): child is RichTextDoc => child !== null)
  if (CONTAINERS.includes(node.type ?? '') && !content?.length) return null
  return content ? { ...node, content } : node
}

/**
 * The description as it is sent, and the files it is sent with: the pictures still in the text (a picture deleted
 * from it is neither declared nor uploaded) and the attachments. A picture's id in the browser is replaced by
 * `fileId(it)`, which must answer the same for the same file every time: a creation is retried with the same ids.
 */
export function draftOf(
  doc: RichTextDoc | null,
  files: readonly DeferredFile[],
  fileId: (localId: string) => string,
): { description?: RichTextDoc; files: ChosenFile[] } {
  const inText = new Set(imageFileIds(doc))
  const sent = files.filter((file) => file.local && (file.kind === 'attachment' || inText.has(file.id)))
  const declared = sent.map((entry): ChosenFile => {
    const { file } = entry.local!
    return { fileId: fileId(entry.id), kind: entry.kind, name: file.name, type: file.type, size: file.size, file }
  })
  const pictures = new Set(sent.filter((file) => file.kind === 'image').map((file) => file.id))
  const mapped =
    doc && pruned(mapImageFileIds(doc, (id) => (isLocalFileId(id) && pictures.has(id) ? fileId(id) : null)))
  return { ...(mapped && !isEmptyRichText(mapped) && { description: mapped }), files: declared }
}

/**
 * The only description the renderer sees. `RichTextView` draws React elements and never HTML, but it trusts the
 * shape of what it is given: `content` that is not a list or a mark named after a member of every object would stop
 * the page. So the document is rebuilt here from the members the editor writes, and nothing else is carried over.
 */
import type { RichTextDoc } from '@operai/ui/rich-text'

const KNOWN = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'hardBreak',
  'image',
])
const MARKS = ['bold', 'italic', 'strike', 'code']
/** Far past what anyone writes by hand; drawing is recursive. */
const MAX_DEPTH = 100

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

function attributes(type: string, value: unknown): Record<string, unknown> | undefined {
  const attrs = record(value)
  if (type === 'orderedList') return Number.isInteger(attrs?.['start']) ? { start: attrs!['start'] } : undefined
  if (type === 'taskItem') return { checked: attrs?.['checked'] === true }
  if (type !== 'image') return undefined
  return {
    fileId: typeof attrs?.['fileId'] === 'string' ? attrs['fileId'] : null,
    alt: typeof attrs?.['alt'] === 'string' ? attrs['alt'] : null,
  }
}

function node(value: unknown, depth: number): RichTextDoc | null {
  const source = record(value)
  if (!source || depth > MAX_DEPTH) return null
  const type = source['type']
  if (type === 'text') {
    if (typeof source['text'] !== 'string') return null
    const written = Array.isArray(source['marks']) ? source['marks'].map((mark) => record(mark)?.['type']) : []
    const marks = MARKS.filter((mark) => written.includes(mark)).map((mark) => ({ type: mark }))
    return { type: 'text', text: source['text'], ...(marks.length > 0 && { marks }) }
  }
  const known = typeof type === 'string' && KNOWN.has(type) ? type : 'unknown'
  const attrs = attributes(known, source['attrs'])
  return {
    type: known,
    ...(attrs && { attrs }),
    ...(Array.isArray(source['content']) && { content: children(source['content'], depth) }),
  }
}

const children = (content: unknown[], depth: number) =>
  content.map((child) => node(child, depth + 1)).filter((child): child is RichTextDoc => child !== null)

/** Null when the value is not a document at all. */
export function safeDoc(value: unknown): RichTextDoc | null {
  const source = record(value)
  if (source?.['type'] !== 'doc') return null
  return { type: 'doc', content: Array.isArray(source['content']) ? children(source['content'], 0) : [] }
}

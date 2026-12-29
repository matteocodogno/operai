import type { DeferredFile, RichTextDoc } from '@operai/ui/rich-text'
import { describe, expect, it } from 'vitest'
import { ATTACHMENT_ACCEPT, declarationOf, descriptionTooLong, draftOf, fileProblem, IMAGE_ACCEPT } from './newTicket'

const local = (id: string, kind: DeferredFile['kind'], name: string, type: string, size = 10): DeferredFile => {
  const file = new File(['x'.repeat(size)], name, { type })
  return { id: `local:${id}`, kind, name, sizeBytes: size, local: { file } }
}
const paragraph = (text?: string): RichTextDoc => ({
  type: 'paragraph',
  ...(text && { content: [{ type: 'text', text }] }),
})
const image = (fileId: string): RichTextDoc => ({ type: 'image', attrs: { fileId, alt: 'shot' } })
const doc = (...content: RichTextDoc[]): RichTextDoc => ({ type: 'doc', content })
const ids = () => {
  const seen = new Map<string, string>()
  return (localId: string) => seen.get(localId) ?? seen.set(localId, `uuid-${seen.size + 1}`).get(localId)!
}

describe('what a creation sends', () => {
  it('names each picture by its chosen id, never by the id of the browser', () => {
    const files = [
      local('1-a.png', 'image', 'a.png', 'image/png'),
      local('2-log.txt', 'attachment', 'log.txt', 'text/plain', 3),
    ]
    const draft = draftOf(doc(paragraph('see'), image('local:1-a.png')), files, ids())
    expect(draft.description).toEqual(doc(paragraph('see'), image('uuid-1')))
    expect(draft.files.map(declarationOf)).toEqual([
      { fileId: 'uuid-1', kind: 'image', name: 'a.png', type: 'image/png', size: 10 },
      { fileId: 'uuid-2', kind: 'attachment', name: 'log.txt', type: 'text/plain', size: 3 },
    ])
  })

  it('declares only the pictures still in the text, each once', () => {
    const files = [local('1', 'image', 'gone.png', 'image/png'), local('2', 'image', 'kept.png', 'image/png')]
    const draft = draftOf(doc(image('local:2'), image('local:2')), files, ids())
    expect(draft.files.map((file) => file.name)).toEqual(['kept.png'])
  })

  it('takes out a picture that is no file of this form', () => {
    const draft = draftOf(doc(paragraph('a'), image('b3c1e0f4-0000-4000-8000-000000000000')), [], ids())
    expect(draft.description).toEqual(doc(paragraph('a')))
  })

  it('drops a quote and a list that a removed picture left empty', () => {
    const quote: RichTextDoc = { type: 'blockquote', content: [image('other')] }
    const list: RichTextDoc = {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [image('other')] }],
    }
    expect(draftOf(doc(paragraph('a'), quote, list), [], ids()).description).toEqual(doc(paragraph('a')))
  })

  it.each([
    ['nothing was written', null],
    ['one empty paragraph', doc(paragraph())],
    ['only spaces', doc(paragraph('   '))],
    ['only a quote whose picture went', doc({ type: 'blockquote', content: [image('other')] })],
  ])('sends no description when %s', (_name, value) => {
    expect(draftOf(value, [], ids())).toEqual({ files: [] })
  })
})

describe('the checks of the form', () => {
  const file = (type: string, size: number) => ({ type, size, name: 'f' }) as File
  const MiB = 1024 * 1024

  it.each([
    ['image', 'image/png', 10 * MiB, null],
    ['image', 'image/png', 10 * MiB + 1, 'size'],
    ['image', 'image/svg+xml', 1, 'type'],
    ['attachment', 'application/pdf', 20 * MiB, null],
    ['attachment', 'image/webp', 15 * MiB, null],
    ['attachment', 'text/csv', 20 * MiB + 1, 'size'],
    ['attachment', 'application/zip', 1, 'type'],
    ['attachment', '', 1, 'type'],
  ] as const)('%s of %s, %i bytes: %s', (kind, type, size, expected) => {
    expect(fileProblem(file(type, size), kind)).toBe(expected)
  })

  it('counts the description as bytes of its JSON, up to 128 KiB', () => {
    const around = JSON.stringify(doc(paragraph('a'))).length - 1
    expect(descriptionTooLong(doc(paragraph('a'.repeat(128 * 1024 - around))))).toBe(false)
    expect(descriptionTooLong(doc(paragraph('a'.repeat(128 * 1024 - around + 1))))).toBe(true)
    expect(descriptionTooLong(doc(paragraph('è'.repeat(70 * 1024))))).toBe(true)
  })
})

it('takes out a picture that does not name a file chosen on this form', () => {
  const picture = (fileId: string): RichTextDoc => ({ type: 'image', attrs: { fileId, alt: null } })
  const text: RichTextDoc = { type: 'doc', content: [paragraph('a'), picture('file-of-another-ticket')] }
  expect(draftOf(text, [], () => 'new-id')).toEqual({
    description: { type: 'doc', content: [paragraph('a')] },
    files: [],
  })
})

it('takes out a picture that names an attachment, or a file of the browser that was not chosen here', () => {
  const log = local('log.txt', 'attachment', 'log.txt', 'text/plain')
  const draft = draftOf(doc(paragraph('a'), image(log.id), image('local:elsewhere')), [log], () => 'new-id')
  expect(draft.description).toEqual(doc(paragraph('a')))
})

it.each(['blockquote', 'bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem'])(
  'takes out a %s with nothing in it, which would be refused',
  (type) => {
    expect(draftOf(doc(paragraph('a'), { type }), [], () => 'new-id').description).toEqual(doc(paragraph('a')))
  },
)

it('offers the file picker the listed types, one by one', () => {
  expect(IMAGE_ACCEPT.split(',')).toEqual(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
})

it('offers the attachment picker types a ticket takes, one by one', () => {
  const offered = ATTACHMENT_ACCEPT.split(',')
  expect(offered).toContain('application/pdf')
  expect(offered.filter((type) => fileProblem(new File(['x'], 'f', { type }), 'attachment') !== null)).toEqual([])
})

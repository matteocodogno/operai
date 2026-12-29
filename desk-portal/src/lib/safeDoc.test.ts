/**
 * A description comes from people outside wellD and from colleagues, whose own edit routes do not apply the closed
 * schema. What reaches the renderer is only the shape it knows.
 */
import { describe, expect, it } from 'vitest'
import { safeDoc } from './safeDoc'

const doc = (...content: unknown[]) => ({ type: 'doc', content })
const paragraph = (...content: unknown[]) => ({ type: 'paragraph', content })

describe('safeDoc', () => {
  it('keeps what the editor writes', () => {
    const written = doc(
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Title' }] },
      paragraph({ type: 'text', text: 'a', marks: [{ type: 'bold' }, { type: 'code' }] }, { type: 'hardBreak' }),
      { type: 'orderedList', attrs: { start: 3, type: null }, content: [{ type: 'listItem', content: [paragraph()] }] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [paragraph()] }] },
      { type: 'image', attrs: { fileId: 'f-1', alt: 'shot' } },
      { type: 'horizontalRule' },
    )
    expect(safeDoc(written)).toEqual(
      doc(
        { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
        paragraph({ type: 'text', text: 'a', marks: [{ type: 'bold' }, { type: 'code' }] }, { type: 'hardBreak' }),
        { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [paragraph()] }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [paragraph()] }] },
        { type: 'image', attrs: { fileId: 'f-1', alt: 'shot' } },
        { type: 'horizontalRule' },
      ),
    )
  })

  it('drops text that is not a string and content that is not a list, which would break the page', () => {
    expect(
      safeDoc(
        doc(paragraph({ type: 'text', text: { toString: 1 } }), { type: 'paragraph', content: 'x' }, null, 7, []),
      ),
    ).toEqual(doc(paragraph(), { type: 'paragraph' }))
  })

  it('keeps only the four marks, once each', () => {
    const marks = [
      { type: 'constructor' },
      { type: 'link', attrs: { href: 'javascript:alert(1)' } },
      null,
      { type: 'bold' },
      { type: 'bold' },
    ]
    expect(safeDoc(doc(paragraph({ type: 'text', text: 'a', marks })))).toEqual(
      doc(paragraph({ type: 'text', text: 'a', marks: [{ type: 'bold' }] })),
    )
    expect(safeDoc(doc(paragraph({ type: 'text', text: 'a', marks: 'bold' })))).toEqual(
      doc(paragraph({ type: 'text', text: 'a' })),
    )
  })

  it('keeps the words of a node it does not know, and none of its attributes', () => {
    const link = { type: 'link', attrs: { href: 'https://evil.example' }, content: [{ type: 'text', text: 'words' }] }
    expect(safeDoc(doc(link))).toEqual(doc({ type: 'unknown', content: [{ type: 'text', text: 'words' }] }))
  })

  it('stops at a depth no editor reaches, rather than overflow the stack', () => {
    let node: unknown = { type: 'text', text: 'deep' }
    for (let level = 0; level < 20_000; level += 1) node = { type: 'blockquote', content: [node] }
    expect(JSON.stringify(safeDoc(doc(node))).length).toBeLessThan(10_000)
  })

  it.each([null, undefined, 'text', 7, [], { type: 'paragraph' }])(
    'is null for what is not a document (%#)',
    (value) => {
      expect(safeDoc(value)).toBeNull()
    },
  )
})

it('stands up to a list and a task written without their attributes', () => {
  const item = (type: string) => ({ type, content: [paragraph()] })
  expect(
    safeDoc(
      doc({ type: 'orderedList', content: [item('listItem')] }, { type: 'taskList', content: [item('taskItem')] }),
    ),
  ).toEqual(
    doc(
      { type: 'orderedList', content: [item('listItem')] },
      { type: 'taskList', content: [{ ...item('taskItem'), attrs: { checked: false } }] },
    ),
  )
})

it.each([[{ type: 'doc' }], [{ type: 'doc', content: 'x' }]])('reads %o as an empty document', (value) => {
  expect(safeDoc(value)).toEqual(doc())
})

describe('what the editor writes is what is drawn', () => {
  const kept = (node: unknown) => (safeDoc({ type: 'doc', content: [node] })!.content as unknown[])[0]

  it.each(['paragraph', 'heading', 'bulletList', 'listItem', 'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak'])(
    'keeps a %s',
    (type) => {
      expect(kept({ type })).toEqual({ type })
    },
  )

  it('keeps all four marks', () => {
    const marks = [{ type: 'bold' }, { type: 'italic' }, { type: 'strike' }, { type: 'code' }]
    expect(kept({ type: 'text', text: 'x', marks })).toEqual({ type: 'text', text: 'x', marks })
  })

  it.each([undefined, { fileId: 7, alt: {} }])('gives a picture only text for a name and a caption (%#)', (attrs) => {
    expect(kept({ type: 'image', attrs })).toEqual({ type: 'image', attrs: { fileId: null, alt: null } })
  })

  it('keeps a hundred levels and no more', () => {
    let node: unknown = { type: 'text', text: 'deep' }
    for (let level = 0; level < 99; level += 1) node = { type: 'blockquote', content: [node] }
    expect(JSON.stringify(safeDoc({ type: 'doc', content: [node] }))).toContain('deep')
    expect(JSON.stringify(safeDoc({ type: 'doc', content: [{ type: 'blockquote', content: [node] }] }))).not.toContain(
      'deep',
    )
  })
})

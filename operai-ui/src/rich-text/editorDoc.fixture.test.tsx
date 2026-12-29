/**
 * @vitest-environment jsdom
 *
 * The document this editor writes, pinned in a file that activities-api reads (specs/20261221-service-desk-portal
 * T4, R-B5). A guest's description is accepted there only in this shape (`activities-api/src/files/editorDoc.ts`,
 * a closed schema), so an editor that writes anything else must fail HERE before it fails a guest. The document is
 * made by the real component: formatted text pasted through the editor's own parse rules, and a picture chosen
 * through its own file input.
 *
 * When this fails because the editor changed on purpose: change the fixture and the server's schema together.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RichTextEditor } from './RichTextEditor'
import type { RichTextDoc } from './RichTextEditor'
import { stubLayoutForRichText } from './jsdomLayout'

stubLayoutForRichText()
afterEach(cleanup)

const FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../activities-api/src/files/fixtures/editorDoc.json',
)

const UPLOADED_ID = '3f8a1c52-9d4e-4b7a-8e21-6c0f5a9b2d17'
const PASTED_ID = 'b7e2d904-1a6c-4f38-9b55-0d8e2c4a7f61'

/** Formatted text as a clipboard holds it: every block and mark the editor knows, and the values it may carry. */
const PASTED = [
  '<h3>A heading with <em>emphasis</em><br>and a second line</h3>',
  '<p>Plain <strong>bold</strong> <em>italic</em> <s>struck</s> <code>code</code> <strong><em><s>all three</s></em></strong><strong><br></strong>after a marked break</p>',
  '<p></p>',
  '<ul><li><p>a bullet</p><ul><li><p>a nested bullet</p></li></ul></li></ul>',
  '<ol><li><p>numbered from one</p></li></ol>',
  '<ol start="4" type="a"><li><p>lettered from d</p></li></ol>',
  '<ul data-type="taskList">',
  '<li data-type="taskItem" data-checked="true"><p>done</p></li>',
  '<li data-type="taskItem" data-checked="false"><p>to do</p></li>',
  '</ul>',
  '<blockquote><p>quoted</p></blockquote>',
  '<pre><code class="language-ts">const answer = 42\nanswer</code></pre>',
  '<pre><code>no language</code></pre>',
  '<hr>',
  `<img data-file-id="${PASTED_ID}">`,
  '<p>the end</p>',
].join('')

const copy = {
  toolbar: 'Formatting',
  bold: 'Bold',
  italic: 'Italic',
  heading: 'Heading',
  bulletList: 'Bulleted list',
  orderedList: 'Numbered list',
  taskList: 'Checklist',
}
const imageCopy = {
  insert: 'Insert image',
  uploading: 'Uploading image…',
  loading: 'Loading image…',
  unavailable: 'Image not available',
}

type TypedNode = { type?: string; content?: TypedNode[]; marks?: { type: string }[] }

const typesIn = (node: TypedNode, nodes = new Set<string>(), marks = new Set<string>()) => {
  if (node.type) nodes.add(node.type)
  node.marks?.forEach((mark) => marks.add(mark.type))
  node.content?.forEach((child) => typesIn(child, nodes, marks))
  return { nodes, marks }
}

describe('the document RichTextEditor writes', () => {
  it('is the committed fixture activities-api accepts, and uses every node and mark the editor has', async () => {
    const onChange = vi.fn()
    render(
      <RichTextEditor
        initialValue={null}
        onChange={onChange}
        label="Description"
        copy={copy}
        images={{
          upload: async () => UPLOADED_ID,
          resolveUrl: async (id) => `https://bucket.test/${id}`,
          accept: 'image/png',
          copy: imageCopy,
        }}
        testIdPrefix="t"
      />,
    )
    const { editor } = screen.getByRole('textbox', { name: 'Description' }) as HTMLElement & { editor: Editor }

    await act(async () => {
      // jsdom has no ClipboardEvent; the editor's paste handler reads nothing but `clipboardData`.
      editor.view.pasteHTML(PASTED, new Event('paste') as ClipboardEvent)
    })
    await act(async () => {
      editor.commands.focus('end')
    })
    await userEvent.upload(screen.getByTestId('t-image-input'), new File(['x'], 'Screen shot.png', { type: 'image/png' }))
    await waitFor(() => expect(JSON.stringify(onChange.mock.calls.at(-1)?.[0])).toContain(UPLOADED_ID))

    const [latest] = onChange.mock.calls.at(-1)! as [RichTextDoc]
    // As it travels: what JSON keeps is what the server receives.
    const sent = JSON.parse(JSON.stringify(latest)) as TypedNode

    expect(sent).toStrictEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')))
    const used = typesIn(sent)
    expect([...used.nodes].sort()).toEqual(Object.keys(editor.schema.nodes).sort())
    expect([...used.marks].sort()).toEqual(Object.keys(editor.schema.marks).sort())
  })
})

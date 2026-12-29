/**
 * The fields of a ticket, the same for a new one (design § S6) and for an edit (S7): the title, the text with its
 * pictures and the attachments. A file that will not be kept is refused at once, by name.
 */
import { Field } from '@operai/ui'
import {
  imageFileIds,
  RichTextFilesField,
  type DeferredFile,
  type DeferredFiles,
  type RichTextDoc,
} from '@operai/ui/rich-text'
import { useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react'
import { useStrings } from '../lib/localeContext'
import { ATTACHMENT_ACCEPT, fileProblem, IMAGE_ACCEPT, MAX_TITLE } from '../lib/newTicket'
import type { FieldProblem } from '../lib/ticketForm'

type Props = {
  testIdPrefix: 'new-ticket' | 'edit-ticket'
  /** While a send runs: nothing can be changed under it. */
  busy: boolean
  /** The button that sends: the focus is on it while the send runs. */
  submit: RefObject<HTMLButtonElement | null>
  title: string
  onTitle: (title: string) => void
  initialDoc: RichTextDoc | null
  doc: RichTextDoc | null
  onDoc: (doc: RichTextDoc) => void
  files: DeferredFiles
  /** Files the ticket holds already and will keep. */
  stored: number
  max: number
  /** A chosen file's words in the list until it is sent. */
  pendingLabel: string
  problem: FieldProblem | null
  /** A new object each time the field must take the focus. */
  focus: { on: FieldProblem } | null
  resolveStoredUrl: (fileId: string) => Promise<string>
  onDownload: (file: DeferredFile) => void
}

export function TicketFields({ testIdPrefix, files, doc, focus, problem, busy, submit, ...props }: Props) {
  const strings = useStrings()
  const t = strings.newTicket
  const root = useRef<HTMLDivElement>(null)

  // A browser drops the focus of an `inert` subtree onto the page's body, and a clicked button does not take it from
  // the field (nor, in Safari, at all). So the send button takes it as the send starts, and only then: a guest who
  // moves it elsewhere while the send runs is left alone.
  useLayoutEffect(() => {
    if (busy) submit.current?.focus()
  }, [busy, submit])

  useEffect(() => {
    if (!focus) return
    const selector =
      focus.on === 'title'
        ? 'input'
        : focus.on === 'files' || focus.on === 'too_many_files'
          ? `[data-testid="${testIdPrefix}-files-add"]`
          : '[role="textbox"][aria-multiline]'
    root.current?.querySelector<HTMLElement>(selector)?.focus()
  }, [focus, testIdPrefix])

  // Files accepted but not yet in the list, so that several chosen at once are counted one by one.
  const accepted = useRef(new Set<File>())
  useEffect(() => accepted.current.clear(), [files.files])
  const check = (file: File, kind: DeferredFile['kind']) => {
    const found = fileProblem(file, kind)
    if (found) return found === 'type' ? t.wrongType(file.name) : t.tooLarge(file.name)
    if (accepted.current.has(file)) return null
    // A picture deleted from the text is not sent, so it is not counted.
    const inText = new Set(imageFileIds(doc))
    const chosen = files.pending.filter((entry) => entry.kind === 'attachment' || inText.has(entry.id)).length
    if (props.stored + chosen + accepted.current.size >= props.max) return t.tooManyFiles(props.max)
    accepted.current.add(file)
    return null
  }

  // Removing a file takes its button away: the focus goes to the next one, or to Attach files.
  const removedAt = useRef<number | null>(null)
  const buttons = () => [
    ...(root.current?.querySelectorAll<HTMLElement>(`[data-testid^="${testIdPrefix}-files-remove-"]`) ?? []),
  ]
  const noteRemoval = (event: MouseEvent) => {
    const at = buttons().findIndex((button) => button.contains(event.target as Node))
    if (at >= 0) removedAt.current = at
  }
  useEffect(() => {
    const at = removedAt.current
    if (at === null) return
    removedAt.current = null
    const next = buttons()[at] ?? root.current?.querySelector<HTMLElement>(`[data-testid="${testIdPrefix}-files-add"]`)
    next?.focus()
  })

  const error =
    problem === 'description_long'
      ? t.descriptionTooLong
      : problem === 'description'
        ? t.descriptionRefused
        : problem === 'picture_gone'
          ? strings.editTicket.pictureGone
          : problem === 'files'
            ? t.fileRefused
            : problem === 'too_many_files'
              ? t.tooManyFiles(props.max)
              : undefined

  return (
    // `inert`, not read-only: the files field has no such mode.
    <div ref={root} className="flex flex-col gap-4" inert={busy} onClickCapture={noteRemoval}>
      <Field label={t.title} required error={problem === 'title' ? t.titleRequired : undefined}>
        {(control) => (
          <input
            {...control}
            type="text"
            maxLength={MAX_TITLE}
            value={props.title}
            onChange={(event) => props.onTitle(event.target.value)}
          />
        )}
      </Field>
      <RichTextFilesField
        label={strings.tickets.description}
        hint={t.descriptionHint(props.max)}
        error={error}
        initialValue={props.initialDoc}
        onChange={props.onDoc}
        injectStyles={false}
        files={files}
        resolveStoredUrl={props.resolveStoredUrl}
        onDownload={props.onDownload}
        imageAccept={IMAGE_ACCEPT}
        attachmentAccept={ATTACHMENT_ACCEPT}
        check={check}
        copy={{
          editor: t.editor,
          images: { ...strings.tickets.images, ...t.images },
          attachments: {
            ...t.attachments,
            pending: props.pendingLabel,
            title: strings.tickets.attachments,
            download: strings.tickets.files.download,
            remove: strings.tickets.files.remove,
          },
        }}
        testIdPrefix={testIdPrefix}
      />
    </div>
  )
}

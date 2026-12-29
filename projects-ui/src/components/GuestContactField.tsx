import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { KeyboardEvent, Ref } from 'react'
import { Banner, Combobox, Field, VisuallyHidden } from '@operai/ui'
import type { ComboboxOption } from '@operai/ui'
import { useResource } from '../hooks/useResource'
import { getDeskContact, getDeskContacts, isContactGone } from '../lib/deskApi'
import type { DeskContactDetail } from '../lib/deskApi'
import { strings } from '../strings'

export type GuestContactHandle = {
  /** The person typed in the address or the name: an answer still on its way must not overwrite it. */
  cancel: () => void
}

/**
 * GuestContactField — the optional **CRM contact** field of the add-guest dialog (specs/20261221-service-desk-portal
 * AC-2.10, AC-2.11, AC-2.12; design W1, R-G14). It reads the client's contacts when the dialog opens, filters them in the
 * browser by name and job title, and reads the chosen one to fill the address and name. It only fills: the dialog owns both
 * fields, and the add carries no contact.
 *
 * The contacts are personal data: they live in this component's state and nowhere else (`useResource` with no `cacheKey`,
 * no web storage), and are gone when the dialog closes.
 *
 * With nothing to offer (no contacts, or a list that could not be read) a sentence takes the field's place, and if the
 * field held the focus `onReplaced` moves it on. Enter in the field never submits the dialog, whatever the list shows: the
 * library's `Combobox` keeps Enter only while an option is highlighted.
 */
export default function GuestContactField({
  projectId,
  reading,
  onReadingChange,
  onFill,
  onRefused,
  onReplaced,
  ref,
}: {
  projectId: string
  /** The chosen contact is being read; the dialog holds it, to keep Add off meanwhile. */
  reading: boolean
  onReadingChange: (reading: boolean) => void
  onFill: (contact: DeskContactDetail) => void
  /** A read refused for the whole dialog (not this field's to word): true when the dialog said it. */
  onRefused: (failure: unknown) => boolean
  /** The field had the focus and is going away. */
  onReplaced: () => void
  ref?: Ref<GuestContactHandle>
}) {
  const t = strings.desk.addDialog
  const [text, setText] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [announced, setAnnounced] = useState('')
  const [refused, setRefused] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | null>(null)
  const focusAfterRetry = useRef(false)
  // The dialog's callbacks change on every render; the list is read once, so it calls the latest ones.
  const handlers = useRef({ onRefused, onReplaced })
  useEffect(() => {
    handlers.current = { onRefused, onReplaced }
  })

  const input = () => wrapperRef.current?.querySelector<HTMLInputElement>('[role="combobox"]') ?? null
  /** Called while the field is still on screen, so that whether it has the focus can be told. */
  const leave = useCallback(() => {
    const field = input()
    if (field !== null && document.activeElement === field) handlers.current.onReplaced()
  }, [])

  const load = useCallback(
    (signal: AbortSignal) =>
      getDeskContacts(projectId, { signal }).then(
        (list) => {
          if (!signal.aborted && list.items.length === 0) leave()
          return list
        },
        (failure: unknown) => {
          if (!signal.aborted) {
            leave()
            if (handlers.current.onRefused(failure)) setRefused(true)
          }
          throw failure
        },
      ),
    [projectId, leave],
  )
  const list = useResource(load, { keepDataOnRetry: true })

  useEffect(() => () => pending.current?.abort(), [])

  useEffect(() => {
    if (!focusAfterRetry.current) return
    const field = input()
    if (field === null) return
    focusAfterRetry.current = false
    field.focus()
  })

  const settle = () => {
    pending.current = null
    onReadingChange(false)
  }

  useImperativeHandle(ref, () => ({
    cancel: () => {
      if (pending.current === null) return
      pending.current.abort()
      settle()
    },
  }))

  const choose = (option: ComboboxOption) => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setText(option.label)
    setChosen(option.label)
    setNote(null)
    setAnnounced('')
    onReadingChange(true)
    getDeskContact(projectId, option.id, { signal: controller.signal }).then(
      (contact) => {
        if (controller.signal.aborted) return
        settle()
        onFill(contact)
        setAnnounced(contact.email === null ? t.noAddress : t.contactFilled(contact.name))
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return
        settle()
        if (isContactGone(failure)) {
          setNote(t.contactGone)
          setText('')
          setChosen(null)
          list.retry()
        } else if (handlers.current.onRefused(failure)) {
          leave()
          setRefused(true)
        } else setNote(t.contactsFailed)
      },
    )
  }

  const contacts = list.data?.items ?? []
  // The chosen name stays in the field; until it is edited it is not a search, so another contact can be picked.
  const needle = text === chosen ? '' : text.trim().toLowerCase()
  const options: ComboboxOption[] = contacts
    .filter((contact) => `${contact.name} ${contact.jobTitle ?? ''}`.toLowerCase().includes(needle))
    .map((contact) => ({ id: contact.id, label: contact.name, secondaryLabel: contact.jobTitle || undefined }))

  const failed = list.status === 'error'
  const empty = list.status === 'ready' && contacts.length === 0
  const loading = list.status === 'loading'
  const expanded = open && !loading
  const hint = loading
    ? t.contactsLoading
    : reading
      ? t.contactReading
      : list.data?.truncated
        ? `${t.contactHint} ${t.contactsTruncated}`
        : t.contactHint

  /** Only the field's Enter: "Try again" is a button, and Enter is how it is pressed. */
  const keepEnter = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
  }

  if (refused) return null
  return (
    <div ref={wrapperRef} onKeyDown={keepEnter} className="flex flex-col gap-2">
      {empty && <p className="text-xs text-soft">{t.noContacts}</p>}
      {failed && (
        <Banner
          tone="warning"
          live="polite"
          retryLabel={t.retry}
          onRetry={() => {
            focusAfterRetry.current = true
            list.retry()
          }}
        >
          {t.contactsFailed}
        </Banner>
      )}
      {!empty && !failed && (
        <Field label={t.contact} hint={hint} testId="project-desk-add-guest-contact">
          {(control) => (
            <Combobox
              id={control.id}
              ariaDescribedBy={control['aria-describedby']}
              value={text}
              disabled={loading}
              onValueChange={(next) => {
                setText(next)
                setNote(null)
                setOpen(true)
              }}
              options={options}
              onSelect={choose}
              isOpen={expanded}
              onOpenChange={setOpen}
              onBlur={() => setOpen(false)}
              emptyState={t.noMatch}
              liveRegionText={expanded ? (options.length === 0 ? t.noMatch : t.contactResults(options.length)) : ''}
              testId="project-desk-add-guest-contact-input"
            />
          )}
        </Field>
      )}
      {/* A failed list already says it could not be read; "no longer in the CRM" is still news. */}
      {note !== null && !(failed && note === t.contactsFailed) && (
        <Banner tone="warning" live="polite">
          {note}
        </Banner>
      )}
      <VisuallyHidden live>{announced}</VisuallyHidden>
    </div>
  )
}

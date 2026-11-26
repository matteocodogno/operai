import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Badge, Button, Card, Field, Icon, PersonPicker, Skeleton, VisuallyHidden } from '@operai/ui'
import type { Person, PersonChoice, PersonLoadFailure } from '@operai/ui'
import { useResource } from '../../hooks/useResource'
import { ApiError } from '../../lib/api'
import { statusOf } from '../../lib/errors'
import { listDirectory } from '../../lib/meetingsApi'
import type { InviteeCandidates } from '../../lib/types'
import { strings } from '../../strings'

/** The participants a meeting can have besides its creator (specs/20261104-meetings AC-5.1, A2): the creator is not counted. */
export const MAX_PARTICIPANTS = 30
const NAME_MAX = 100
const DEFAULT_RETRY_SECONDS = 60

/**
 * One invitee other than the creator, as the form holds it. A colleague is an Operai user (their address is never
 * shown or sent); an external is a name and an email, wherever it came from: a picked CRM contact is copied into one
 * and nothing in it says so afterwards (D11). An external with an empty `email` is an "Email needed" row (AC-7.3).
 */
export type ParticipantRow =
  | { key: string; kind: 'user'; userId: string; name: string }
  | { key: string; kind: 'external'; name: string; email: string; organisation?: string }

/**
 * What a mailbox looks like to the eye: one `@`, something either side, a dot in the domain, no spaces. The server decides.
 * A string, not a function, so the page can test an address with the same rule (`new RegExp(EMAIL_PATTERN)`).
 */
export const EMAIL_PATTERN = '^[^\\s@]+@[^\\s@.]+(?:\\.[^\\s@.]+)+$'
export const EMAIL_MAX = 254
const EMAIL_RULE = new RegExp(EMAIL_PATTERN)
const looksLikeEmail = (value: string): boolean => value.length <= EMAIL_MAX && EMAIL_RULE.test(value)

/** The id of the inline email control of row `n` is this followed by `n`: the summary of errors points at it. */
export const PARTICIPANT_EMAIL_ID = 'meetings-schedule-participant-email-'

/** How the colleague picker reads a failed directory call (it knows nothing of our HTTP client). */
const classifyDirectoryError = (error: unknown): PersonLoadFailure => {
  if (error instanceof ApiError) {
    if (error.status === 403) return { kind: 'forbidden' }
    if (error.status === 429)
      return { kind: 'rate_limited', retryAfterSeconds: error.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS }
  }
  return { kind: 'failed' }
}

const loadDirectory = async (signal: AbortSignal): Promise<Person[]> =>
  (await listDirectory({ signal })).users.map((user) => ({ id: user.id, name: user.name, email: user.email }))

const NO_CANDIDATES = (): Promise<InviteeCandidates> => Promise.resolve({ state: 'none' })

type Contact = { key: string; name: string; email: string }

/** The contacts the server offered that can be picked: with a name and an email (a contact without one is never offered), once each. */
const usableContacts = (contacts: unknown): Contact[] => {
  if (!Array.isArray(contacts)) return []
  const seen = new Set<string>()
  const usable: Contact[] = []
  for (const contact of contacts as unknown[]) {
    if (typeof contact !== 'object' || contact === null) continue
    const { key, name, email } = contact as Record<string, unknown>
    if (typeof key !== 'string' || typeof name !== 'string' || typeof email !== 'string') continue
    if (key === '' || email.trim() === '' || seen.has(key)) continue
    seen.add(key)
    usable.push({ key, name: name.trim(), email: email.trim() })
  }
  return usable
}

/** Where focus goes after a change that removes the control the person was on. */
type FocusTarget = { kind: 'remove'; key: string } | { kind: 'picker' } | { kind: 'limit' } | null

export type ParticipantsEditorProps = {
  rows: readonly ParticipantRow[]
  onChange: (rows: ParticipantRow[]) => void
  /** The caller's id: never offered as a colleague (the caller is the organiser, always invited). */
  callerId: string | null
  /** Asks the host for its company's contacts. Null: the host has none to ask (no host, or a host that offers none). */
  loadCandidates: ((signal: AbortSignal) => Promise<InviteeCandidates>) | null
  /** The sentence of the problem the server or the page found with row `i` (`participants[i]…`). */
  rowErrors?: Readonly<Record<number, string>>
  /** The problem with the list as a whole (`participants`, too many). */
  listError?: string | undefined
  /** The form is being sent: nothing changes. */
  disabled?: boolean
}

/**
 * The Participants card of the schedule form (design.md S1 §3, F3; AC-2.1 to AC-2.4, AC-7.3). The caller is always the first
 * row, "You" with an Organiser mark and no Remove, and is not counted: "n of 30" counts the people added. Three ways in: a
 * colleague from the directory (`PersonPicker`), a contact of the host's company when the server offers any, and a typed
 * name and email. At the limit every adder is out of reach (`aria-disabled` on the button, a disabled group for the
 * pickers) and the limit is written next to the count. A contact picked becomes a plain external row (D11). Controlled: the
 * page owns the rows and every error. After a Remove focus goes to the next Remove, else the colleague picker.
 */
export function ParticipantsEditor({
  rows,
  onChange,
  callerId,
  loadCandidates,
  rowErrors = {},
  listError,
  disabled = false,
}: ParticipantsEditorProps) {
  const t = strings.schedule.participants
  const errors = strings.schedule.errors
  const pickerCopy = strings.participants.dialog.picker

  const rootRef = useRef<HTMLDivElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const limitRef = useRef<HTMLParagraphElement>(null)
  const nextKey = useRef(0)
  const focusAfter = useRef<FocusTarget>(null)

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [typedErrors, setTypedErrors] = useState<{ name?: string | undefined; email?: string | undefined }>({})
  const [announcement, setAnnouncement] = useState('')
  // Rows that arrived without an address keep their Email field while it is typed into (it would vanish with the first character).
  const [needy, setNeedy] = useState<ReadonlySet<string>>(() => new Set())
  const newlyNeedy = rows.flatMap((row) => (row.kind === 'external' && row.email.trim() === '' && !needy.has(row.key) ? [row.key] : []))
  if (newlyNeedy.length > 0) setNeedy(new Set([...needy, ...newlyNeedy]))

  const atLimit = rows.length >= MAX_PARTICIPANTS
  const full = atLimit || disabled

  const fetchCandidates = useMemo(() => loadCandidates ?? NO_CANDIDATES, [loadCandidates])
  const candidates = useResource(fetchCandidates)

  useEffect(() => {
    const target = focusAfter.current
    if (target === null) return
    focusAfter.current = null
    const root = rootRef.current
    if (root === null) return
    if (target.kind === 'remove') {
      Array.from(root.querySelectorAll<HTMLElement>('[data-remove-key]'))
        .find((button) => button.getAttribute('data-remove-key') === target.key)
        ?.focus()
    } else if (target.kind === 'limit') {
      limitRef.current?.focus()
    } else {
      // The colleague picker, or, where the directory is off limits for this caller (a read-only field), the typed name.
      const combobox = root.querySelector<HTMLElement>('[data-testid="meetings-schedule-colleague-input"]')
      ;(combobox ?? nameRef.current)?.focus()
    }
  }, [rows])

  const freshKey = () => `participant-${nextKey.current++}`

  const emails = new Set(rows.flatMap((row) => (row.kind === 'external' ? [row.email.trim().toLowerCase()] : [])))

  const add = (row: ParticipantRow, announce: string) => {
    if (atLimit || disabled) return
    onChange([...rows, row])
    setAnnouncement(strings.schedule.participants.added(announce))
    // The 30th person takes the pickers out of reach: the limit text is where focus lands, so it is not lost.
    if (rows.length + 1 >= MAX_PARTICIPANTS) focusAfter.current = { kind: 'limit' }
  }

  const pickColleague = (choice: PersonChoice | null) => {
    if (choice === null || atLimit || disabled) return
    if (choice.id === callerId || rows.some((row) => row.kind === 'user' && row.userId === choice.id)) return
    add({ key: freshKey(), kind: 'user', userId: choice.id, name: choice.label }, choice.label)
  }

  const contacts = useMemo(
    () => (candidates.status === 'ready' && candidates.data?.state === 'ok' ? usableContacts(candidates.data.contacts) : []),
    [candidates.status, candidates.data],
  )
  const organisation =
    candidates.status === 'ready' && candidates.data?.state === 'ok' && typeof candidates.data.organisation === 'string'
      ? candidates.data.organisation.trim()
      : ''

  const loadContacts = useCallback(
    async (): Promise<Person[]> => contacts.map((contact) => ({ id: contact.key, name: contact.name, email: contact.email })),
    [contacts],
  )

  const pickContact = (choice: PersonChoice | null) => {
    if (choice === null) return
    const contact = contacts.find((candidate) => candidate.key === choice.id)
    if (contact === undefined || emails.has(contact.email.toLowerCase())) return
    add(
      {
        key: freshKey(),
        kind: 'external',
        name: contact.name,
        email: contact.email,
        ...(organisation !== '' ? { organisation } : {}),
      },
      contact.name,
    )
  }

  const addTyped = () => {
    if (atLimit || disabled) return
    const trimmedName = name.trim()
    const trimmedEmail = email.trim()
    const found: { name?: string; email?: string } = {}
    if (trimmedName === '') found.name = errors.nameRequired
    else if (trimmedName.length > NAME_MAX) found.name = errors.nameTooLong
    if (!looksLikeEmail(trimmedEmail)) found.email = errors.email
    else if (emails.has(trimmedEmail.toLowerCase())) found.email = errors.alreadyAdded
    setTypedErrors(found)
    if (found.name !== undefined) {
      nameRef.current?.focus()
      return
    }
    if (found.email !== undefined) {
      emailRef.current?.focus()
      return
    }
    add({ key: freshKey(), kind: 'external', name: trimmedName, email: trimmedEmail }, trimmedName)
    setName('')
    setEmail('')
    // Focus stays where the person is typing, ready for the next one (unless the limit took the adders away).
    if (rows.length + 1 < MAX_PARTICIPANTS) nameRef.current?.focus()
  }

  const remove = (index: number) => {
    const row = rows[index]
    if (row === undefined || disabled) return
    const following = rows[index + 1]
    focusAfter.current = following !== undefined ? { kind: 'remove', key: following.key } : { kind: 'picker' }
    setAnnouncement(t.removed(row.name))
    onChange(rows.filter((_, position) => position !== index))
  }

  const setRowEmail = (index: number, value: string) =>
    onChange(rows.map((row, position) => (position === index && row.kind === 'external' ? { ...row, email: value } : row)))

  // Enter in a typed field adds the person; it never submits the schedule form around it.
  const onTypedKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    addTyped()
  }

  // Nor does Enter in a picker (an empty list, or a closed one) send the form.
  const onPickerKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter') event.preventDefault()
  }

  const excludedContacts = contacts.filter((contact) => emails.has(contact.email.toLowerCase())).map((contact) => contact.key)

  const candidateFailed =
    candidates.status === 'error' && statusOf(candidates.error) !== 403 && statusOf(candidates.error) !== 422

  return (
    <Card title={t.title} data-testid="meetings-schedule-participants">
      <div ref={rootRef} className="flex flex-col gap-4">
        <div>
          <p className="m-0 text-sm text-soft" data-testid="meetings-schedule-participants-count">
            {t.count(rows.length, MAX_PARTICIPANTS)}
          </p>
          {atLimit && (
            <p
              ref={limitRef}
              tabIndex={-1}
              id="meetings-schedule-participants-limit"
              className="field-hint m-0"
              data-testid="meetings-schedule-participants-limit"
            >
              {t.limit}
            </p>
          )}
          {listError !== undefined && (
            <p role="alert" className="field-error m-0" data-testid="meetings-schedule-participants-error">
              {listError}
            </p>
          )}
        </div>

        <ul aria-label={t.listLabel} className="m-0 flex list-none flex-col divide-y divide-rule p-0">
          <li className="flex flex-wrap items-center gap-2 py-2" data-testid="meetings-schedule-participant-you">
            <span className="text-sm">{t.you}</span>
            <Badge tone="accent">{t.organiser}</Badge>
          </li>
          {rows.map((row, index) => {
            const rowError = rowErrors[index]
            const needsEmail = row.kind === 'external' && (row.email.trim() === '' || needy.has(row.key))
            return (
              <li key={row.key} className="flex flex-wrap items-center gap-2 py-2" data-testid="meetings-schedule-participant">
                <span className="text-sm">{row.name}</span>
                {row.kind === 'user' ? (
                  <Badge>{t.colleague}</Badge>
                ) : (
                  <>
                    {!needsEmail && <span className="text-xs text-soft">{row.email}</span>}
                    <Badge>{t.external}</Badge>
                  </>
                )}
                <Button
                  variant="ghost"
                  iconOnly
                  className="ml-auto"
                  aria-label={t.remove(row.name)}
                  disabled={disabled}
                  data-remove-key={row.key}
                  data-participant-index={index}
                  onClick={() => remove(index)}
                >
                  <Icon name="close" />
                </Button>
                {needsEmail && row.kind === 'external' && (
                  <div className="basis-full">
                    <Field
                      id={`${PARTICIPANT_EMAIL_ID}${index}`}
                      label={t.emailFor(row.name)}
                      hint={t.emailNeeded}
                      error={rowError}
                      required
                    >
                      {(control) => (
                        <input
                          {...control}
                          type="email"
                          autoComplete="off"
                          value={row.email}
                          disabled={disabled}
                          onChange={(event) => setRowEmail(index, event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.preventDefault()
                          }}
                        />
                      )}
                    </Field>
                  </div>
                )}
                {!needsEmail && rowError !== undefined && (
                  <span role="alert" className="field-error basis-full" data-testid="meetings-schedule-participant-error">
                    {rowError}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        {rows.length === 0 && <p className="m-0 text-sm text-soft">{t.empty}</p>}

        <fieldset disabled={full} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0" onKeyDown={onPickerKey}>
          <PersonPicker
            label={t.addColleague}
            load={loadDirectory}
            classifyError={classifyDirectoryError}
            value={null}
            onChange={pickColleague}
            exclude={[...(callerId !== null ? [callerId] : []), ...rows.flatMap((row) => (row.kind === 'user' ? [row.userId] : []))]}
            clearOnSelect
            testId="meetings-schedule-colleague"
            copy={pickerCopy}
          />

          {candidates.status === 'loading' && loadCandidates !== null && (
            <div data-testid="meetings-schedule-contacts-loading">
              <VisuallyHidden live role="status">
                {t.contactsLoading}
              </VisuallyHidden>
              <Skeleton width={240} height={14} />
            </div>
          )}
          {candidateFailed && (
            <div className="flex flex-wrap items-center gap-2" data-testid="meetings-schedule-contacts-failed">
              <p role="status" className="m-0 text-sm text-soft">
                {t.contactsFailed}
              </p>
              <Button variant="ghost" size="sm" onClick={candidates.retry}>
                {strings.common.retry}
              </Button>
            </div>
          )}
          {candidates.status === 'ready' && candidates.data?.state === 'ok' && (
            <PersonPicker
              key={`${organisation}|${contacts.length}`}
              label={t.addContact(organisation)}
              load={loadContacts}
              value={null}
              onChange={pickContact}
              exclude={excludedContacts}
              clearOnSelect
              testId="meetings-schedule-contact"
              copy={{ ...pickerCopy, noMatch: t.noContactsWithEmail, failed: t.contactsFailed }}
            />
          )}
        </fieldset>

        <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0" disabled={disabled} onKeyDown={onTypedKey}>
          <legend className="field-label p-0">{t.addOther}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t.name} error={typedErrors.name}>
              {(control) => (
                <input
                  {...control}
                  ref={nameRef}
                  type="text"
                  autoComplete="off"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value)
                    if (typedErrors.name !== undefined) setTypedErrors((current) => ({ ...current, name: undefined }))
                  }}
                  data-testid="meetings-schedule-typed-name"
                />
              )}
            </Field>
            <Field label={t.email} error={typedErrors.email}>
              {(control) => (
                <input
                  {...control}
                  ref={emailRef}
                  type="email"
                  autoComplete="off"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value)
                    if (typedErrors.email !== undefined) setTypedErrors((current) => ({ ...current, email: undefined }))
                  }}
                  data-testid="meetings-schedule-typed-email"
                />
              )}
            </Field>
          </div>
          <div>
            <Button
              variant="secondary"
              size="sm"
              aria-disabled={atLimit || undefined}
              aria-describedby={atLimit ? 'meetings-schedule-participants-limit' : undefined}
              onClick={() => {
                if (!atLimit) addTyped()
              }}
              data-testid="meetings-schedule-typed-add"
            >
              {t.add}
            </Button>
          </div>
        </fieldset>

        <VisuallyHidden live data-testid="meetings-schedule-participants-live">
          {announcement}
        </VisuallyHidden>
      </div>
    </Card>
  )
}

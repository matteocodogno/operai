import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Button, ConfirmDialog, Field, FormDialog, StatePanel } from '@operai/ui'
import { useDeskWrite } from '../hooks/useDeskWrite'
import { useRefusedFieldFocus } from '../hooks/useRefusedFieldFocus'
import { ApiError } from '../lib/api'
import { entryLabel, hasName, looksLikeEmail, nameFits, withGuestAdded, withGuestRemoved } from '../lib/desk'
import { addGuest, commonRefusal, deskRefusalOf, removeGuest } from '../lib/deskApi'
import type { AccessEmail, DeskContactDetail, DeskEntry, DeskView } from '../lib/deskApi'
import { hasErrors } from '../lib/validate'
import type { Errors } from '../lib/validate'
import { strings } from '../strings'
import GuestContactField from './GuestContactField'
import type { GuestContactHandle } from './GuestContactField'

/** Up to this many entries show at once; the rest are behind Show all (design § Desk card, the AttachedTeams pattern). */
const ENTRIES_SHOWN = 10

type Written = {
  /** A write was refused because the project is closed or cancelled (409 `project_not_open`): the card reads again when the dialog closes. */
  onClosedRefused: () => void
  /** A dialog closed: the card reads again if a write was refused as closed. */
  onDialogClosed: () => void
  /** A guest was added: the card says so, and what became of their access email. `entry` is null when the answer had none. */
  onAdded: (entry: DeskEntry | null, accessEmail: AccessEmail | undefined) => void
  /** A guest is off the list: the card says so. */
  onRemoved: (guestId: string) => void
}

type Latest = {
  desk: DeskView
  replace: (next: DeskView) => void
  retry: () => void
}

/** Shows the list after a guest write, and reads the desk again when a colleague's change came in between (D33). */
const show = (current: Latest, after: { desk: DeskView; missedWrite: boolean }) => {
  current.replace(after.desk)
  if (after.missedWrite) current.retry()
}

/**
 * AddGuestDialog — the **Add a guest** form (S5, F5; portal W1): an optional CRM contact that fills the two fields below it,
 * an email address and an optional name. Refusals map to the field they concern; the values stay. The address is personal
 * data: it goes in the request body only — never a URL, a log, a test id.
 */
function AddGuestDialog({
  projectId,
  latest,
  onClosedRefused,
  onDialogClosed,
  onAdded,
  onCancel,
}: Pick<Written, 'onClosedRefused' | 'onDialogClosed'> & {
  projectId: string
  latest: { current: Latest }
  /** `position` is the entry's place in the list now: past the first ten, the list must show them all to focus it. */
  onAdded: (entry: DeskEntry | null, position: number, accessEmail: AccessEmail | undefined) => void
  onCancel: () => void
}) {
  const t = strings.desk.addDialog
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [errors, setErrors] = useState<Errors<'email' | 'name'>>({})
  const { fieldsRef, focusRefused } = useRefusedFieldFocus()
  const write = useDeskWrite({ onClosedRefused })
  const [reading, setReading] = useState(false)
  const [noAddress, setNoAddress] = useState(false)
  const contactRef = useRef<GuestContactHandle>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const refuse = (field: 'email' | 'name', message: string) => {
    setErrors({ [field]: message })
    focusRefused()
  }

  const emailError = () => (looksLikeEmail(email) ? undefined : t.errors.invalid)
  const nameError = () => (nameFits(name) ? undefined : t.errors.nameTooLong)

  /** The desk was deactivated meanwhile: nothing here can be added any more, and the card catches up. */
  const blockInactive = () => {
    write.block(t.errors.inactive)
    latest.current.retry()
  }

  /** A contact read refused for a reason that is the dialog's, worded as an add refused for it (design W1). */
  const refuseRead = (failure: unknown): boolean => {
    const refusal = deskRefusalOf(failure)
    if (refusal === 'desk_inactive') blockInactive()
    else if (refusal === 'project_not_open') {
      write.block(strings.desk.errors.projectClosedChange)
      onClosedRefused()
    } else if (refusal === 'forbidden' || refusal === 'out_of_scope') write.setError(commonRefusal(failure))
    else return false
    return true
  }

  const fill = (contact: DeskContactDetail) => {
    setName(contact.name)
    setEmail(contact.email ?? '')
    setNoAddress(contact.email === null)
    setErrors({})
  }

  const submit = () => {
    if (write.blocked || reading) return
    const found = { email: emailError(), name: nameError() }
    setErrors(found)
    if (hasErrors(found)) return focusRefused()
    const trimmedName = name.trim()
    write.send(
      () => addGuest(projectId, { email: email.trim(), ...(trimmedName ? { name: trimmedName } : {}) }),
      (answer) => {
        const current = latest.current
        if (typeof answer?.version !== 'number' || !answer.entry) {
          // An answer without the desk's version cannot be trusted as the next precondition: read the desk instead.
          current.retry()
          return onAdded(null, -1, undefined)
        }
        const after = withGuestAdded(current.desk, answer.entry, answer.version)
        show(current, after)
        onAdded(
          answer.entry,
          after.desk.guests.findIndex((entry) => entry.guestId === answer.entry.guestId),
          answer.accessEmail,
        )
      },
      (refusal, failure) => {
        if (refusal === 'domain_not_allowed') refuse('email', t.errors.domain)
        else if (refusal === 'already_listed') refuse('email', t.errors.listed)
        else if (refusal === 'desk_inactive') blockInactive()
        else if (failure instanceof ApiError && failure.status === 429) {
          // Adding sends mail to an outside address, so a person may add only so many in a while; the values stay.
          const seconds = failure.retryAfterSeconds
          write.setError(t.tooMany(seconds === null ? null : Math.max(1, Math.ceil(seconds / 60))))
        } else if (failure instanceof ApiError && failure.status === 400 && failure.code === 'validation_failed') {
          if (failure.extras.field === 'name') refuse('name', t.errors.nameTooLong)
          else refuse('email', t.errors.invalid)
        } else return false
        return true
      },
    )
  }

  return (
    <FormDialog
      title={t.title}
      submitLabel={t.submit}
      busyLabel={t.busy}
      cancelLabel={strings.common.cancel}
      closeLabel={strings.common.close}
      busy={write.busy}
      canSubmit={email.trim() !== '' && !write.blocked && !reading}
      error={write.error}
      onSubmit={submit}
      onCancel={() => {
        onCancel()
        onDialogClosed()
      }}
      testIdPrefix="project-desk-add-guest-dialog"
    >
      <div ref={fieldsRef} className="contents">
        <GuestContactField
          ref={contactRef}
          projectId={projectId}
          reading={reading}
          onReadingChange={(now) => {
            setReading(now)
            // What was said about the contact chosen before is not about this one.
            if (now) setNoAddress(false)
          }}
          onFill={fill}
          onRefused={refuseRead}
          onReplaced={() => emailRef.current?.focus()}
        />
        <Field
          label={t.email}
          required
          hint={noAddress ? t.noAddress : t.emailHint}
          error={errors.email}
          testId="project-desk-add-guest-email"
        >
          {(control) => (
            <input
              {...control}
              ref={emailRef}
              type="email"
              inputMode="email"
              autoComplete="off"
              spellCheck={false}
              value={email}
              onChange={(event: FormEvent<HTMLInputElement>) => {
                contactRef.current?.cancel()
                setNoAddress(false)
                setEmail(event.currentTarget.value)
                setErrors((current) => ({ ...current, email: undefined }))
              }}
              onBlur={() =>
                setErrors((current) => ({ ...current, email: email.trim() === '' ? undefined : emailError() }))
              }
            />
          )}
        </Field>
        <Field label={t.name} hint={t.nameHint} error={errors.name} testId="project-desk-add-guest-name">
          {(control) => (
            <input
              {...control}
              type="text"
              autoComplete="off"
              value={name}
              onChange={(event: FormEvent<HTMLInputElement>) => {
                contactRef.current?.cancel()
                setName(event.currentTarget.value)
                setErrors((current) => ({ ...current, name: undefined }))
              }}
              onBlur={() => setErrors((current) => ({ ...current, name: nameError() }))}
            />
          )}
        </Field>
      </div>
    </FormDialog>
  )
}

/**
 * RemoveGuestDialog — the confirmation of Remove (S6, F6, D-6): the guest's tickets stay and the address can be added again.
 * A guest a colleague removed first (404 `guest_not_listed`) is the wanted outcome: the desk is read again and the card says
 * the guest is removed.
 */
function RemoveGuestDialog({
  projectId,
  entry,
  latest,
  onClosedRefused,
  onDialogClosed,
  onRemoved,
  onCancel,
  closed,
}: Pick<Written, 'onClosedRefused' | 'onDialogClosed'> & {
  projectId: string
  /** The project is closed or cancelled: the guest cannot be added back, and the confirmation says so. */
  closed: boolean
  entry: DeskEntry
  latest: { current: Latest }
  onRemoved: () => void
  onCancel: () => void
}) {
  const t = strings.desk.removeDialog
  const write = useDeskWrite({ onClosedRefused })

  const confirm = () =>
    write.send(
      () => removeGuest(projectId, entry.guestId),
      (answer) => {
        const current = latest.current
        if (typeof answer?.version === 'number') {
          show(current, withGuestRemoved(current.desk, entry.guestId, answer.version))
        } else {
          current.retry()
        }
        onRemoved()
      },
      (refusal) => {
        if (refusal !== 'guest_not_listed') return false
        latest.current.retry()
        onRemoved()
        return true
      },
    )

  return (
    <ConfirmDialog
      title={t.title(entryLabel(entry))}
      tone="danger"
      confirmLabel={t.confirm}
      busyLabel={t.busy}
      cancelLabel={t.cancel}
      closeLabel={strings.common.close}
      busy={write.busy}
      error={write.error}
      confirmDisabledReason={write.blocked ? strings.desk.errors.projectClosedChange : undefined}
      onConfirm={confirm}
      onCancel={() => {
        onCancel()
        onDialogClosed()
      }}
      testIdPrefix="project-desk-remove-guest-dialog"
    >
      {closed ? t.closedBody : t.body}
    </ConfirmDialog>
  )
}

/**
 * DeskGuests — the Guests section of the Desk card: the desk's list, Add guest and Remove (specs/20261221-service-desk
 * AC-1.10, AC-2.1, AC-2.2, AC-2.3, AC-2.7, AC-2.9; design S5, S6, F5, F6, D-1, D-9). Each entry shows its name, else its
 * email, and the email under a name (D-1); ten show, the rest are behind Show all.
 *
 * What it offers follows what the server will accept, and the server decides every write: a manager gets Add and Remove;
 * on a closed or cancelled project Add stays but is `aria-disabled` and described by the card's closed note, and Remove
 * stays, its confirmation saying the guest cannot be added back (AC-1.10 as amended, D39); on a deactivated desk Add is
 * `aria-disabled` and says to reactivate (Remove still works). A
 * write answers the desk's version after it (R-D33): the card takes it as the desk's next one, and reads nothing between.
 * Dialogs are siblings of the section, never inside a form (ADR 20261118).
 */
export default function DeskGuests({
  projectId,
  desk,
  replace,
  retry,
  closed,
  closedNoteId,
  focusToken,
  onAdded,
  onRemoved,
  onClosedRefused,
  onDialogClosed,
}: Written & {
  projectId: string
  desk: DeskView
  replace: (next: DeskView) => void
  retry: () => void
  closed: boolean
  /** The id of the card's closed note: what a disabled control is described by on a closed project. */
  closedNoteId: string
  /** Changes (to a number above 0) when the card wants focus on the Guests heading (after Activate). */
  focusToken: number
}) {
  const t = strings.desk.guests
  const listId = useId()
  const reasonId = useId()
  const [dialog, setDialog] = useState<'add' | { remove: DeskEntry } | null>(null)
  const [all, setAll] = useState(false)
  const [headingToken, setHeadingToken] = useState(0)
  // A fresh object per add: the effect below runs once for each, in the render that already draws the new entry.
  const [focusEntry, setFocusEntry] = useState<{ guestId: string } | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const labelRefs = useRef(new Map<string, HTMLSpanElement>())
  // The dialogs finish after the card may have re-rendered or re-read: they write onto the latest desk, never a captured one.
  const latest = useRef<Latest>({ desk, replace, retry })
  useLayoutEffect(() => {
    latest.current = { desk, replace, retry }
  })

  useEffect(() => {
    if (focusToken > 0 || headingToken > 0) headingRef.current?.focus()
  }, [focusToken, headingToken])
  useEffect(() => {
    if (focusEntry !== null) labelRefs.current.get(focusEntry.guestId)?.focus()
  }, [focusEntry])

  const mayManage = desk.may.manage
  const entries = desk.guests
  const shown = all ? entries : entries.slice(0, ENTRIES_SHOWN)
  const empty = closed ? t.empty.closed : mayManage ? t.empty.manager : t.empty.reader
  const addBlocked = closed || !desk.active
  const addProps = addBlocked
    ? ({ 'aria-disabled': true, 'aria-describedby': closed ? closedNoteId : reasonId } as const)
    : {}

  return (
    <>
      <div data-testid="project-desk-guests" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h4 ref={headingRef} tabIndex={-1} className="text-sm font-medium text-text">
            {t.title} <span className="text-xs font-normal text-soft">{t.count(entries.length)}</span>
          </h4>
          {mayManage && (
            <Button
              size="sm"
              aria-haspopup="dialog"
              onClick={() => {
                if (!addBlocked) setDialog('add')
              }}
              data-testid="project-desk-guest-add"
              {...addProps}
            >
              {t.add}
            </Button>
          )}
        </div>
        {mayManage && !closed && !desk.active && (
          <p id={reasonId} className="text-xs text-soft">
            {t.addInactive}
          </p>
        )}
        {entries.length === 0 ? (
          <StatePanel headingLevel={4} title={empty.title} testId="project-desk-guests-empty">
            {empty.body}
          </StatePanel>
        ) : (
          <>
            <ul
              id={listId}
              aria-label={t.listLabel(entries.length)}
              data-testid="project-desk-guest-list"
              className="flex flex-col gap-1"
            >
              {shown.map((entry) => {
                const label = entryLabel(entry)
                return (
                  <li
                    key={entry.guestId}
                    data-testid={`project-desk-guest-${entry.guestId}`}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span
                        data-guest-label
                        tabIndex={-1}
                        ref={(element) => {
                          if (element) labelRefs.current.set(entry.guestId, element)
                          else labelRefs.current.delete(entry.guestId)
                        }}
                        className="break-words text-sm font-medium text-text"
                      >
                        {label}
                      </span>
                      {hasName(entry) && <span className="break-words text-xs text-soft">{entry.email}</span>}
                    </span>
                    {mayManage && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-haspopup="dialog"
                        aria-label={t.remove(label)}
                        onClick={() => setDialog({ remove: entry })}
                        data-testid={`project-desk-guest-remove-${entry.guestId}`}
                      >
                        {t.removeShort}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
            {entries.length > ENTRIES_SHOWN && (
              <Button
                size="sm"
                variant="ghost"
                className="self-start"
                aria-expanded={all}
                aria-controls={listId}
                onClick={() => setAll((current) => !current)}
                data-testid="project-desk-guests-more"
              >
                {all ? t.showFewer : t.showAll(entries.length)}
              </Button>
            )}
          </>
        )}
      </div>
      {dialog === 'add' && (
        <AddGuestDialog
          projectId={projectId}
          latest={latest}
          onClosedRefused={onClosedRefused}
          onDialogClosed={onDialogClosed}
          onCancel={() => setDialog(null)}
          onAdded={(entry, position, accessEmail) => {
            setDialog(null)
            if (position >= ENTRIES_SHOWN) setAll(true)
            onAdded(entry, accessEmail)
            if (entry) setFocusEntry({ guestId: entry.guestId })
          }}
        />
      )}
      {dialog !== null && dialog !== 'add' && (
        <RemoveGuestDialog
          projectId={projectId}
          entry={dialog.remove}
          closed={closed}
          latest={latest}
          onClosedRefused={onClosedRefused}
          onDialogClosed={onDialogClosed}
          onCancel={() => setDialog(null)}
          onRemoved={() => {
            const removed = dialog.remove.guestId
            setDialog(null)
            onRemoved(removed)
            setHeadingToken((count) => count + 1)
          }}
        />
      )}
    </>
  )
}

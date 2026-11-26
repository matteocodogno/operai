import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  Banner,
  Button,
  Card,
  DateTimeInput,
  FactList,
  Field,
  Icon,
  PageHeader,
  RadioGroupField,
  SectionsEditor,
  Skeleton,
  VisuallyHidden,
  focusFirstInvalid,
  resolveLocale,
} from '@operai/ui'
import {
  AGENDA_MAX_POINTS,
  blankAgendaRow,
  inputsOf,
  validateAgendaRows,
  type AgendaRow,
} from '../components/agenda/agendaRows'
import { HostProblemFrame } from '../components/meetingForm/HostProblemFrame'
import { MeetingBasicsFields, TITLE_MAX } from '../components/meetingForm/MeetingBasicsFields'
import { RadioOption } from '../components/meetingForm/RadioOption'
import { HOST_NOT_FOUND_CODES, useHostLookup } from '../components/meetingForm/useHostLookup'
import { codeOf, errorMessage, fieldErrorsOf, isAuthUnavailable, statusOf } from '../lib/errors'
import { createMeeting } from '../lib/meetingsApi'
import type { CreateMeetingInput } from '../lib/meetingsApi'
import type { HostRef, MeetingFormat, MeetingLanguage, MeetingSource } from '../lib/types'
import { strings } from '../strings'

// The one thing this page hands to the meeting page it navigates to: a flag in the history state
// (no query parameter to bookmark, gone on reload), so the new meeting can say "Meeting created".
declare module '@tanstack/react-router' {
  interface HistoryState {
    meetingCreated?: boolean
    /** Set by the meeting page after its creator deletes the meeting: the list confirms it. */
    meetingDeleted?: boolean
  }
}

type FieldName = 'title' | 'startsAt' | 'format' | 'language' | 'source'
type FieldErrors = Partial<Record<FieldName, string>>

const FIELD_ORDER: readonly FieldName[] = ['title', 'format', 'startsAt', 'language', 'source']
const isFieldName = (name: string): name is FieldName => (FIELD_ORDER as readonly string[]).includes(name)

const two = (n: number) => String(n).padStart(2, '0')

/** A `datetime-local` value (the person's local time, minutes) for an instant. */
const toLocalInput = (date: Date) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`

/**
 * The host reference of the link that opened this page (`?hostApp=crm&hostType=deal&hostId=…`).
 * An incomplete reference is no reference. The router's search parser reads a numeric-looking
 * value as a number, so values are put back through `String`; that is exact for any id the
 * suite issues (UUIDs, small integers), not for digits beyond 2^53.
 */
const parseHostRef = (search: Record<string, unknown>): HostRef | null => {
  const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  const app = text(search['hostApp'])
  const entityType = text(search['hostType'])
  const entityId = text(search['hostId'])
  return app && entityType && entityId ? { app, entityType, entityId } : null
}

/**
 * A suggested title from the link that opened this page (`?title=…`, specs/20261104-meetings A18: a
 * meeting started from a project task is titled after the task). Only a prefill; blank or over-long
 * is ignored.
 */
const parseSuggestedTitle = (search: Record<string, unknown>): string | null => {
  const raw = search['title']
  const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : ''
  return value !== '' && value.length <= TITLE_MAX ? value : null
}

/**
 * The new meeting page (specs/20261104-meetings S2, F1, F2; T56): a form (a page, not a dialog), opened
 * from the list or from a host record (`?hostApp&hostType&hostId`). A host record is looked up as the
 * caller, its title prefills the title, and it is shown read-only as "<Entity> · <title>".
 * A meeting is never created against a record that could not be checked (AC-11.6), but a standalone
 * one can always be started.
 */
export default function NewMeetingPage() {
  const t = strings.newMeeting
  const navigate = useNavigate()
  const search = useSearch({ strict: false })
  const hostRef = parseHostRef(search)
  const suggestedTitle = parseSuggestedTitle(search)
  const { lookedUp, problem, retry, names, hostText, markGone, clearGone } = useHostLookup(hostRef)

  const formRef = useRef<HTMLFormElement>(null)
  const sourceRadioName = useId()

  // `null` until the person types: until then the title is the suggested one (`?title=`), else the host record's.
  const [titleInput, setTitleInput] = useState<string | null>(null)
  const [startsAt, setStartsAt] = useState(() => toLocalInput(new Date()))
  const [format, setFormat] = useState<MeetingFormat>('online')
  const [language, setLanguage] = useState<MeetingLanguage>(() => resolveLocale())
  const [source, setSource] = useState<MeetingSource>('recorded')
  const [agendaRows, setAgendaRows] = useState<AgendaRow[]>([])
  const [agendaErrors, setAgendaErrors] = useState<ReturnType<typeof validateAgendaRows>>(null)

  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [focusTick, setFocusTick] = useState(0)

  // After a failed submit, the first invalid control takes focus once the errors are on screen.
  useEffect(() => {
    if (focusTick > 0) focusFirstInvalid(formRef.current)
  }, [focusTick])

  const title = titleInput ?? suggestedTitle ?? lookedUp?.title ?? ''

  const startStandalone = () => {
    clearGone()
    void navigate({ to: '/new', replace: true })
  }

  const validate = (): FieldErrors => {
    const found: FieldErrors = {}
    const trimmed = title.trim()
    if (trimmed === '') found.title = t.errors.titleRequired
    else if (trimmed.length > TITLE_MAX) found.title = t.errors.titleTooLong
    if (startsAt === '' || Number.isNaN(new Date(startsAt).getTime())) found.startsAt = t.errors.startsAtInvalid
    return found
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setFormError(null)
    const found = validate()
    setErrors(found)
    const agendaFound = validateAgendaRows(agendaRows)
    setAgendaErrors(agendaFound)
    if (Object.keys(found).length > 0 || agendaFound !== null) {
      setFocusTick((tick) => tick + 1)
      return
    }

    const input: CreateMeetingInput = {
      title: title.trim(),
      format,
      startsAt: new Date(startsAt).toISOString(),
      language,
      source,
      ...(hostRef !== null ? { host: hostRef } : {}),
      ...(agendaRows.length > 0 ? { agenda: inputsOf(agendaRows).map(({ title, note }) => ({ title, note })) } : {}),
    }
    setBusy(true)
    try {
      const created = await createMeeting(input)
      // `meetingCreated` lets the meeting page confirm "Meeting created" where the person lands.
      await navigate({ to: '/m/$id', params: { id: created.id }, state: { meetingCreated: true } })
    } catch (error) {
      setBusy(false)
      const fields = fieldErrorsOf(error)
      if (fields.length > 0) {
        const named: FieldErrors = {}
        const unplaced: string[] = []
        for (const { field, message } of fields) {
          if (isFieldName(field)) named[field] ??= message
          else unplaced.push(message)
        }
        setErrors(named)
        setFormError(unplaced.length > 0 ? unplaced.join(' ') : null)
        setFocusTick((tick) => tick + 1)
      } else if (hostRef !== null && statusOf(error) === 422 && HOST_NOT_FOUND_CODES.has(codeOf(error) ?? '')) {
        markGone()
      } else {
        setErrors({})
        setFormError(isAuthUnavailable(error) ? strings.common.authUnavailable.body : errorMessage(error))
      }
    }
  }

  const back = (
    <Link to="/" className="link" data-testid="meetings-new-back">
      <Icon name="arrow-left" /> {t.back}
    </Link>
  )

  const header = <PageHeader title={t.heading} titleId="meetings-new-page-heading" back={back} />

  const frame = (content: ReactNode) => (
    <section aria-labelledby="meetings-new-page-heading" data-testid="meetings-new-page">
      {header}
      {content}
    </section>
  )

  if (problem !== null) {
    return frame(
      <HostProblemFrame
        problem={problem}
        entityName={names.entity}
        onRetry={retry}
        onStandalone={startStandalone}
        testIdPrefix="meetings-new"
      />,
    )
  }

  return frame(
    <form ref={formRef} noValidate onSubmit={onSubmit} data-testid="meetings-new-form">
      <Card title={t.detailsTitle}>
        <div className="flex flex-col gap-4">
          {hostRef !== null && (
            <FactList
              items={[
                {
                  id: 'host',
                  term: t.linkedTo,
                  value:
                    hostText !== null && hostText.kind !== 'missing' ? (
                      hostText.text
                    ) : (
                      <>
                        <VisuallyHidden live role="status">
                          {t.loadingHost}
                        </VisuallyHidden>
                        <Skeleton width={160} height={14} />
                      </>
                    ),
                },
              ]}
              testId="meetings-new-linked"
            />
          )}

          {Object.keys(errors).length > 0 && (
            <Banner tone="danger" data-testid="meetings-new-error-summary">
              {t.errors.summary}
            </Banner>
          )}

          <MeetingBasicsFields
            title={title}
            onTitleChange={setTitleInput}
            format={format}
            onFormatChange={setFormat}
            language={language}
            onLanguageChange={setLanguage}
            errors={errors}
            titleTestId="meetings-new-title"
            afterFormat={
              <Field label={t.fields.startsAt} hint={t.fields.startsAtHint} error={errors.startsAt} required>
                {(control) => (
                  <DateTimeInput
                    {...control}
                    value={startsAt}
                    onChange={(event) => setStartsAt(event.target.value)}
                    data-testid="meetings-new-starts-at"
                  />
                )}
              </Field>
            }
          />

          <RadioGroupField label={t.fields.source} error={errors.source} required>
            <RadioOption
              name={`${sourceRadioName}-source`}
              value="recorded"
              current={source}
              label={t.source.recorded}
              hint={t.source.recordedHint}
              onSelect={setSource}
            />
            <RadioOption
              name={`${sourceRadioName}-source`}
              value="uploaded"
              current={source}
              label={t.source.uploaded}
              hint={t.source.uploadedHint}
              onSelect={setSource}
            />
            <RadioOption
              name={`${sourceRadioName}-source`}
              value="text"
              current={source}
              label={t.source.text}
              hint={t.source.textHint}
              onSelect={setSource}
            />
          </RadioGroupField>

          <SectionsEditor
            sections={agendaRows}
            onChange={(next) => {
              setAgendaRows(next)
              if (agendaErrors !== null) setAgendaErrors(validateAgendaRows(next))
            }}
            createSection={blankAgendaRow}
            max={AGENDA_MAX_POINTS}
            rowErrors={agendaErrors ?? undefined}
            disabled={busy}
            testIdPrefix="meetings-new-agenda"
            copy={{
              ...strings.agenda.dialog.sections,
              legend: strings.agenda.newMeeting.legend,
              hint: strings.agenda.newMeeting.hint,
            }}
          />

          {formError && (
            <p className="form-error" role="alert" data-testid="meetings-new-form-error">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => void navigate({ to: '/' })}>
              {t.cancel}
            </Button>
            <Button type="submit" variant="primary" busy={busy} data-testid="meetings-new-submit">
              {busy ? t.submitting : t.submit}
            </Button>
          </div>
        </div>
      </Card>
    </form>,
  )
}

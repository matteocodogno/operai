import { useId } from 'react'
import type { ReactNode } from 'react'
import { Field, RadioGroupField } from '@operai/ui'
import type { MeetingFormat, MeetingLanguage } from '../../lib/types'
import { strings } from '../../strings'
import { RadioOption } from './RadioOption'

export const TITLE_MAX = 200

export interface MeetingBasicsErrors {
  title?: string
  format?: string
  language?: string
}

/**
 * The fields the new-meeting and the schedule forms share: title, format and language. The copy is the
 * new-meeting page's (`strings.newMeeting`), so both forms say the same words. `afterFormat` is where a
 * form puts the fields that sit between format and language (the new-meeting form's start time).
 * `formatHint.online` is the Format field's hint, shown while Online is selected, and `languageHint` replaces the
 * Language field's hint; a form that passes neither keeps the new-meeting defaults (no format hint).
 */
export function MeetingBasicsFields({
  title,
  onTitleChange,
  format,
  onFormatChange,
  language,
  onLanguageChange,
  errors,
  titleTestId,
  afterFormat,
  formatHint,
  languageHint,
}: {
  title: string
  onTitleChange: (value: string) => void
  format: MeetingFormat
  onFormatChange: (value: MeetingFormat) => void
  language: MeetingLanguage
  onLanguageChange: (value: MeetingLanguage) => void
  errors: MeetingBasicsErrors
  titleTestId?: string
  afterFormat?: ReactNode
  formatHint?: { online?: string }
  languageHint?: string
}) {
  const t = strings.newMeeting
  const radioName = useId()
  return (
    <>
      <Field label={t.fields.title} hint={t.fields.titleHint} error={errors.title} required>
        {(control) => (
          <input
            {...control}
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            data-testid={titleTestId}
          />
        )}
      </Field>

      <RadioGroupField
        label={t.fields.format}
        hint={format === 'online' ? formatHint?.online : undefined}
        error={errors.format}
        required
      >
        {(['online', 'in_person'] as const).map((value) => (
          <RadioOption
            key={value}
            name={`${radioName}-format`}
            value={value}
            current={format}
            label={t.format[value]}
            onSelect={onFormatChange}
          />
        ))}
      </RadioGroupField>

      {afterFormat}

      <RadioGroupField
        label={t.fields.language}
        hint={languageHint ?? t.fields.languageHint}
        error={errors.language}
        required
      >
        {(['en', 'it'] as const).map((value) => (
          <RadioOption
            key={value}
            name={`${radioName}-language`}
            value={value}
            current={language}
            label={t.language[value]}
            onSelect={onLanguageChange}
          />
        ))}
      </RadioGroupField>
    </>
  )
}

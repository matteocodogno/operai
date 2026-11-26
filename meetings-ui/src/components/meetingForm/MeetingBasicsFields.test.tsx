/**
 * @vitest-environment jsdom
 *
 * The fields the two meeting forms share: title, format, language (AC-1.1).
 */
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { MeetingFormat, MeetingLanguage } from '../../lib/types'
import { en } from '../../strings'
import { MeetingBasicsFields } from './MeetingBasicsFields'
import type { MeetingBasicsErrors } from './MeetingBasicsFields'

afterEach(cleanup)

function Harness({
  errors = {},
  withSlot = false,
  hints = false,
}: {
  errors?: MeetingBasicsErrors
  withSlot?: boolean
  hints?: boolean
}) {
  const [title, setTitle] = useState('Kick-off')
  const [format, setFormat] = useState<MeetingFormat>('online')
  const [language, setLanguage] = useState<MeetingLanguage>('en')
  return (
    <form>
      <MeetingBasicsFields
        title={title}
        onTitleChange={setTitle}
        format={format}
        onFormatChange={setFormat}
        language={language}
        onLanguageChange={setLanguage}
        errors={errors}
        titleTestId="the-title"
        afterFormat={withSlot ? <p data-testid="slot">between</p> : undefined}
        formatHint={hints ? { online: 'Online hint' } : undefined}
        languageHint={hints ? 'Language hint' : undefined}
      />
    </form>
  )
}

const t = en.newMeeting

describe('MeetingBasicsFields', () => {
  it('keeps the new-meeting defaults without overrides: no format hint, the default language hint', () => {
    render(<Harness />)
    expect(screen.queryByText('Online hint')).toBeNull()
    expect(screen.getByText(t.fields.languageHint)).not.toBeNull()
  })

  it('formatHint.online shows only while Online is selected; languageHint replaces the default', async () => {
    render(<Harness hints />)
    expect(screen.getByText('Online hint')).not.toBeNull()
    expect(screen.getByText('Language hint')).not.toBeNull()
    expect(screen.queryByText(t.fields.languageHint)).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: t.format.in_person }))
    expect(screen.queryByText('Online hint')).toBeNull()
  })

  it('renders the title and the format and language radios with their current values', () => {
    render(<Harness />)
    expect((screen.getByTestId('the-title') as HTMLInputElement).value).toBe('Kick-off')
    expect((screen.getByRole('radio', { name: t.format.online }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: t.format.in_person }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('radio', { name: t.language.en }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('radiogroup', { name: new RegExp(t.fields.format) })).not.toBeNull()
    expect(screen.getByRole('radiogroup', { name: new RegExp(t.fields.language) })).not.toBeNull()
  })

  it('selecting a radio reports the value and moves the selection; typing reports the title', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('radio', { name: t.format.in_person }))
    expect((screen.getByRole('radio', { name: t.format.in_person }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: t.format.online }) as HTMLInputElement).checked).toBe(false)
    await userEvent.click(screen.getByRole('radio', { name: t.language.it }))
    expect((screen.getByRole('radio', { name: t.language.it }) as HTMLInputElement).checked).toBe(true)
    await userEvent.type(screen.getByTestId('the-title'), ' call')
    expect((screen.getByTestId('the-title') as HTMLInputElement).value).toBe('Kick-off call')
  })

  it('the format and language groups are separate radio groups', () => {
    render(<Harness />)
    const names = new Set(screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).name))
    expect(names.size).toBe(2)
  })

  it('shows an error on its field and marks the control invalid', () => {
    render(<Harness errors={{ title: 'Title needed' }} />)
    expect(screen.getByText('Title needed')).not.toBeNull()
    expect(screen.getByTestId('the-title').getAttribute('aria-invalid')).toBe('true')
  })

  it('puts the afterFormat slot between format and language', () => {
    render(<Harness withSlot />)
    const slot = screen.getByTestId('slot')
    const online = screen.getByRole('radio', { name: t.format.online })
    const english = screen.getByRole('radio', { name: t.language.en })
    expect(online.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(slot.compareDocumentPosition(english) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

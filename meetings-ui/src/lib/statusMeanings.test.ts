import { STATUS } from '@operai/ui'
import { describe, expect, it } from 'vitest'
import { en, it as italian } from '../strings'
import { ANSWER_LABEL_KEY, ANSWER_MEANING, MEETING_STATUS_MEANING, SUMMARY_STATUS_MEANING } from './statusMeanings'

describe('status meanings (design.md Conventions › Statuses)', () => {
  it('maps every derived meeting status to the suite dictionary, as the design fixes it', () => {
    expect(MEETING_STATUS_MEANING).toEqual({
      draft: 'draft',
      recording: 'pending',
      interrupted: 'attention',
      processing: 'pending',
      ready: 'settled',
      failed: 'failed',
      cancelled: 'voided',
    })
  })

  it('maps cancelled to the dictionary meaning "No longer counts" (muted tone, ban glyph), not to a new one', () => {
    expect(MEETING_STATUS_MEANING.cancelled).toBe('voided')
    expect(STATUS.voided).toEqual({ tone: 'muted', icon: 'ban' })
  })

  it('maps every summary status the same way', () => {
    expect(SUMMARY_STATUS_MEANING).toEqual({ generating: 'pending', ready: 'settled', failed: 'failed' })
  })

  it('only uses meanings the library knows (a typo would render no badge style)', () => {
    for (const meaning of [
      ...Object.values(MEETING_STATUS_MEANING),
      ...Object.values(SUMMARY_STATUS_MEANING),
      ...Object.values(ANSWER_MEANING),
    ]) {
      expect(Object.keys(STATUS)).toContain(meaning)
    }
  })

  it('has a label for each status in both languages, and no label without a status', () => {
    for (const catalog of [en, italian]) {
      expect(Object.keys(catalog.common.status.meeting).sort()).toEqual(Object.keys(MEETING_STATUS_MEANING).sort())
      expect(Object.keys(catalog.common.status.summary).sort()).toEqual(Object.keys(SUMMARY_STATUS_MEANING).sort())
    }
  })
})

describe('invitee answers (design.md Conventions › Statuses, AC-5.4)', () => {
  it('maps each answer to the dictionary, as the design fixes it', () => {
    expect(ANSWER_MEANING).toEqual({
      accepted: 'active',
      declined: 'failed',
      tentative: 'info',
      noAnswer: 'pending',
    })
  })

  it('every answer has a text label in both languages (colour and glyph never carry it alone)', () => {
    for (const catalog of [en, italian]) {
      for (const answer of Object.keys(ANSWER_MEANING) as (keyof typeof ANSWER_MEANING)[]) {
        const label = catalog.participants.answer[ANSWER_LABEL_KEY[answer]]
        expect(label.trim(), answer).not.toBe('')
      }
      expect(catalog.participants.answer.prefix.trim()).not.toBe('')
    }
  })

  it('labels the four answers apart: no two answers read the same', () => {
    for (const catalog of [en, italian]) {
      const labels = Object.values(ANSWER_LABEL_KEY).map((key) => catalog.participants.answer[key])
      expect(new Set(labels).size).toBe(labels.length)
    }
  })

  it('the label table has no key without an answer', () => {
    expect(Object.keys(ANSWER_LABEL_KEY).sort()).toEqual(Object.keys(ANSWER_MEANING).sort())
    for (const catalog of [en, italian]) {
      expect(Object.keys(catalog.participants.answer).filter((key) => key !== 'prefix').sort()).toEqual(
        Object.values(ANSWER_LABEL_KEY).sort(),
      )
    }
  })

  it('the cancelled label of the status dictionary and the one of the meeting namespace are the same word', () => {
    expect(en.meeting.status.cancelled).toBe(en.common.status.meeting.cancelled)
    expect(italian.meeting.status.cancelled).toBe(italian.common.status.meeting.cancelled)
  })
})

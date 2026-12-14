/**
 * hostFilter — which host filter is set, and when it blocks the whole view (specs/20261112-time-tracking AC-4.11; specs/20261112-project-hours
 * AC-4.8; design S4): the rules My hours and Everyone's hours share.
 */
import { describe, expect, it } from 'vitest'
import { HoursApiError } from './errors'
import { blockingFilter, hostFilterOf, refusedMeetingsRead } from './hostFilter'
import type { DealChoice, ProjectChoice } from './searchers'

const PROJECT: ProjectChoice = { id: 'p1', name: 'Project Alpha', companyName: null }
const DEAL: DealChoice = { id: 'd1', title: 'Acme renewal', companyName: 'Acme' }

const refusal = (rawCode: string) => new HoursApiError({ status: 503, title: 'x', rawCode })

describe('hostFilterOf', () => {
  it('is the project when a project is picked, with or without a deal: the person is never told about a filter that is not set', () => {
    expect(hostFilterOf({ project: PROJECT, deal: null })).toBe('project')
    expect(hostFilterOf({ project: PROJECT, deal: DEAL })).toBe('project')
  })

  it('is the deal when only a deal is picked, and nothing when neither is', () => {
    expect(hostFilterOf({ project: null, deal: DEAL })).toBe('deal')
    expect(hostFilterOf({ project: null, deal: null })).toBeNull()
  })
})

describe('refusedMeetingsRead', () => {
  it('is a read refused with host_unavailable: Meetings could not say which meetings are linked', () => {
    expect(refusedMeetingsRead({ status: 'error', error: refusal('host_unavailable') })).toBe(true)
  })

  it('is not any other failure, nor a read that is loading, loaded or not asked', () => {
    expect(refusedMeetingsRead({ status: 'error', error: refusal('authz_unavailable') })).toBe(false)
    expect(refusedMeetingsRead({ status: 'error', error: new TypeError('Failed to fetch') })).toBe(false)
    expect(refusedMeetingsRead({ status: 'loading' })).toBe(false)
    expect(refusedMeetingsRead({ status: 'loaded', data: null })).toBe(false)
    expect(refusedMeetingsRead({ status: 'idle' })).toBe(false)
  })
})

describe('blockingFilter', () => {
  it('is the filter that is set when the view met the refusal', () => {
    expect(blockingFilter('project', true)).toBe('project')
    expect(blockingFilter('deal', true)).toBe('deal')
  })

  it('is nothing without a refusal, and nothing without a host filter (a refusal then blocks nothing)', () => {
    expect(blockingFilter('project', false)).toBeNull()
    expect(blockingFilter(null, true)).toBeNull()
    expect(blockingFilter(null, false)).toBeNull()
  })
})

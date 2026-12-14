/**
 * bannerNotes — what a view of hours tells its banners (specs/20261112-time-tracking T25; AC-4.7, AC-4.10; specs/20261112-project-hours
 * AC-4.10): the grouping whose meeting link did not answer, and when two sets of notes are the same.
 */
import { describe, expect, it } from 'vitest'
import { totalsAnswer } from '../test-support/fakeApi'
import { NO_BANNERS, groupingUnavailableOf, sameBanners } from './bannerNotes'

describe('groupingUnavailableOf', () => {
  it('is the deal grouping while the meeting → deal link did not answer, and the project grouping while the project link did not', () => {
    expect(groupingUnavailableOf('deal', totalsAnswer([], ['meeting-deals']))).toBe('deal')
    expect(groupingUnavailableOf('project', totalsAnswer([], ['meeting-projects']))).toBe('project')
  })

  it('is nothing when the link of another grouping did not answer, when every link answered, and with no totals yet', () => {
    expect(groupingUnavailableOf('deal', totalsAnswer([], ['meeting-projects']))).toBeNull()
    expect(groupingUnavailableOf('project', totalsAnswer([], ['meeting-deals']))).toBeNull()
    expect(groupingUnavailableOf('category', totalsAnswer([], ['meeting-deals', 'meeting-projects']))).toBeNull()
    expect(groupingUnavailableOf('deal', totalsAnswer([]))).toBeNull()
    expect(groupingUnavailableOf('project', null)).toBeNull()
  })
})

describe('sameBanners', () => {
  it('is true for notes that say the same, whatever object holds them', () => {
    expect(sameBanners(NO_BANNERS, { sources: [], groupingUnavailable: null, hiddenNames: false })).toBe(true)
    expect(
      sameBanners(
        { sources: ['crm', 'meeting-deals'], groupingUnavailable: 'deal', hiddenNames: true },
        { sources: ['crm', 'meeting-deals'], groupingUnavailable: 'deal', hiddenNames: true },
      ),
    ).toBe(true)
  })

  it('is false when the sources, the grouping or the hidden names differ', () => {
    expect(sameBanners(NO_BANNERS, { ...NO_BANNERS, sources: ['crm'] })).toBe(false)
    expect(sameBanners(NO_BANNERS, { ...NO_BANNERS, groupingUnavailable: 'project' })).toBe(false)
    expect(
      sameBanners({ ...NO_BANNERS, groupingUnavailable: 'deal' }, { ...NO_BANNERS, groupingUnavailable: 'project' }),
    ).toBe(false)
    expect(sameBanners(NO_BANNERS, { ...NO_BANNERS, hiddenNames: true })).toBe(false)
  })
})

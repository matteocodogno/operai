/**
 * pendingImports — which local estimates are still offered (AC-5.1, issue #3).
 * Covers the shapes `estimai_imported` can take, including hand-edited / corrupt ones.
 */
import { describe, expect, it } from 'vitest'
import { pendingImports } from './useImportOffer'
import type { EstimateListItem } from '../lib/estimatesApi'
import type { ProjectMeta } from '../types'

const local = (id: string, name: string): ProjectMeta => ({
  id,
  name,
  author: 'A',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const inAccount = (id: string, name: string): EstimateListItem => ({
  id,
  name,
  author: '',
  updatedAt: '2026-11-01T00:00:00.000Z',
  access: 'owner',
  owner: null,
  closedAt: null,
  crmDealId: null,
})

const ids = (metas: ProjectMeta[]) => metas.map((m) => m.id)

describe('pendingImports', () => {
  it('never offers an estimate recorded as imported, with an empty account', () => {
    expect(ids(pendingImports([local('a', 'Alpha')], [], { a: ['srv-1'] }))).toEqual([])
  })

  it('still offers an estimate that was never recorded and is not in the account', () => {
    expect(ids(pendingImports([local('a', 'Alpha')], [inAccount('x', 'Other')], { b: ['srv-1'] }))).toEqual(['a'])
  })

  it('offers an estimate whose recorded list is empty (nothing was imported)', () => {
    expect(ids(pendingImports([local('a', 'Alpha')], [], { a: [] }))).toEqual(['a'])
  })

  it.each([
    ['a string', 'srv-1'],
    ['a number', 5],
    ['null', null],
    ['an object', { id: 'srv-1' }],
  ])('treats a malformed record entry (%s) as not recorded and falls back to the name match', (_label, bad) => {
    const imported = { a: bad } as unknown as Record<string, string[]>
    expect(ids(pendingImports([local('a', 'Alpha')], [], imported))).toEqual(['a'])
    expect(ids(pendingImports([local('a', 'Alpha')], [inAccount('x', 'Alpha')], imported))).toEqual([])
  })

  it('treats a whitespace-only name as unnamed and matches the untitled fallback', () => {
    expect(ids(pendingImports([local('a', '   ')], [inAccount('x', 'Untitled')], {}))).toEqual([])
    expect(ids(pendingImports([local('a', '   ')], [inAccount('x', 'Senza titolo')], {}))).toEqual([])
    expect(ids(pendingImports([local('a', '   ')], [inAccount('x', 'Alpha')], {}))).toEqual(['a'])
  })

  it('lets each untitled account estimate account for at most one unnamed local estimate', () => {
    const unnamed = [local('a', ''), local('b', '  ')]
    // One "Untitled" made in the account (not imported): it may stand for one, never both.
    expect(ids(pendingImports(unnamed, [inAccount('x', 'Untitled')], {}))).toEqual(['b'])
    expect(ids(pendingImports(unnamed, [inAccount('x', 'Untitled'), inAccount('y', 'Senza titolo')], {}))).toEqual([])
  })

  it('does not count the copy of a recorded import as an untitled match for another unnamed estimate', () => {
    const unnamed = [local('a', ''), local('b', '')]
    expect(ids(pendingImports(unnamed, [inAccount('srv-a', 'Untitled')], { a: ['srv-a'] }))).toEqual(['b'])
  })

  it('does not let an unnamed local estimate match a named account estimate of another name', () => {
    expect(ids(pendingImports([local('a', '')], [inAccount('x', 'untitled')], {}))).toEqual(['a'])
  })

  it('matches names ignoring surrounding whitespace on both sides', () => {
    expect(ids(pendingImports([local('a', ' Alpha ')], [inAccount('x', 'Alpha  ')], {}))).toEqual([])
  })

  it('filters per estimate: recorded ones dropped, the rest kept in order', () => {
    const metas = [local('a', 'A'), local('b', 'B'), local('c', 'C')]
    expect(ids(pendingImports(metas, [], { b: ['srv'] }))).toEqual(['a', 'c'])
  })
})

/**
 * How a person is named (specs/20261112-time-tracking T29; AC-4.8, design S4 "Filters card"): "Unknown user" for a name that could
 * not be read, "(deactivated)" for a closed account. One rule for the Person filter, the entries, the totals and `./HostHours`.
 */
import { describe, expect, it } from 'vitest'
import { strings } from '../strings'
import { personName } from './personName'

describe('personName', () => {
  it('is the name as auth resolved it', () => {
    expect(personName('Ada Lovelace', 'active')).toBe('Ada Lovelace')
  })

  it('is "Unknown user" for a name that could not be read (null, status unknown)', () => {
    expect(personName(null, 'unknown')).toBe(strings.everyone.person.unknown)
    expect(personName(null, 'unknown')).toBe('Unknown user')
  })

  it('is "Unknown user" too for an active person whose name did not come, and for a blank one', () => {
    expect(personName(null, 'active')).toBe('Unknown user')
    expect(personName('  ', 'active')).toBe('Unknown user')
  })

  it('marks a deactivated account: its name (none is kept by auth) followed by "(deactivated)"', () => {
    expect(personName('Ada Lovelace', 'deleted')).toBe('Ada Lovelace (deactivated)')
    expect(personName(null, 'deleted')).toBe('Unknown user (deactivated)')
  })
})

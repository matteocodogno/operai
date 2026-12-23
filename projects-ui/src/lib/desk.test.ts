import { describe, expect, it } from 'vitest'
import type { DeskEntry, DeskView } from './deskApi'
import { afterDeskWrite, entryLabel, hasName, looksLikeEmail, nameFits, withGuestAdded, withGuestRemoved } from './desk'

const entry = (guestId: string, email: string, name: string | null = null): DeskEntry => ({
  guestId,
  email,
  name,
  addedAt: '2026-12-02T10:00:00.000Z',
})

const desk = (over: Partial<DeskView> = {}): DeskView => ({
  id: 'd1',
  projectId: 'p1',
  active: true,
  activatedAt: '2026-12-01T09:00:00.000Z',
  deactivatedAt: null,
  defaultAssignee: { id: 'u-ada', name: 'Ada', onProject: true },
  guests: [],
  version: 4,
  may: { manage: true },
  ...over,
})

describe('how an entry reads (AC-2.9)', () => {
  it('is its name, else its email address; a blank name is no name', () => {
    expect(entryLabel(entry('g1', 'a@client.test', 'Anna'))).toBe('Anna')
    expect(entryLabel(entry('g1', 'a@client.test'))).toBe('a@client.test')
    expect(entryLabel(entry('g1', 'a@client.test', '  '))).toBe('a@client.test')
    expect(hasName(entry('g1', 'a@client.test', '  '))).toBe(false)
  })
})

describe('what the Add guest form checks before asking the server', () => {
  it.each(['a@client.test', '  a@client.test  ', 'a.b+c@sub.client.test'])('takes %j', (value) =>
    expect(looksLikeEmail(value)).toBe(true),
  )
  it.each(['', 'a', 'a@b', 'a b@client.test', 'a@@client.test', '@client.test'])('refuses %j', (value) =>
    expect(looksLikeEmail(value)).toBe(false),
  )
  it('takes a name of 120 characters, not 121, spaces around it aside', () => {
    expect(nameFits(` ${'x'.repeat(120)} `)).toBe(true)
    expect(nameFits('x'.repeat(121))).toBe(false)
  })
})

describe('the desk after a guest write (D33)', () => {
  const g1 = entry('g1', 'zoe@client.test')
  const g2 = entry('g2', 'x@client.test', 'Bea')

  it('puts an added entry in label order, whatever the case, and takes the next version', () => {
    const { desk: next, missedWrite } = withGuestAdded(
      desk({ guests: [g2, g1] }),
      entry('g3', 'MID@client.test'.toLowerCase(), 'martha'),
      5,
    )
    expect(next.guests.map((guest) => guest.guestId)).toEqual(['g2', 'g3', 'g1'])
    expect(next.version).toBe(5)
    expect(missedWrite).toBe(false)
  })

  it('replaces an entry it already shows instead of listing it twice', () => {
    const { desk: next } = withGuestAdded(desk({ guests: [g1] }), { ...g1, name: 'Zoe' }, 5)
    expect(next.guests).toEqual([{ ...g1, name: 'Zoe' }])
  })

  it('drops a removed entry and takes the next version', () => {
    const { desk: next, missedWrite } = withGuestRemoved(desk({ guests: [g2, g1] }), 'g2', 5)
    expect(next.guests).toEqual([g1])
    expect(next.version).toBe(5)
    expect(missedWrite).toBe(false)
  })

  it('keeps the version it saw when somebody else wrote in between, and says so', () => {
    const added = withGuestAdded(desk(), g1, 6)
    expect(added).toMatchObject({ missedWrite: true, desk: { version: 4, guests: [g1] } })
    const removed = withGuestRemoved(desk({ guests: [g1] }), 'g1', 7)
    expect(removed).toMatchObject({ missedWrite: true, desk: { version: 4, guests: [] } })
  })
})

describe('the desk after a write that answers it whole (AC-1.6)', () => {
  const answered = (id: string, onProject: boolean | null) =>
    desk({ active: false, version: 5, defaultAssignee: { id, name: 'X', onProject } })

  it.each([true, false, null])(
    'keeps what the card knew (%s) of the same person when the answer did not look',
    (known) => {
      const previous = desk({ defaultAssignee: { id: 'u-ada', name: 'Ada', onProject: known } })
      expect(afterDeskWrite(previous, answered('u-ada', null))).toEqual(answered('u-ada', known))
    },
  )

  it('takes the answer when it says, for another person, and when the card held no desk', () => {
    const off = desk({ defaultAssignee: { id: 'u-ada', name: 'Ada', onProject: false } })
    expect(afterDeskWrite(off, answered('u-ada', true)).defaultAssignee.onProject).toBe(true)
    expect(afterDeskWrite(off, answered('u-bob', null)).defaultAssignee.onProject).toBeNull()
    expect(afterDeskWrite(null, answered('u-ada', null)).defaultAssignee.onProject).toBeNull()
  })
})

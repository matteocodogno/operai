import { describe, expect, it } from 'vitest'
import { assignable } from './people'
import type { Person } from './types'

const person = (id: string, deleted = false): Person => ({ id, name: id, deleted })

describe('assignable (the task form and the desk share it; design § Component reuse)', () => {
  it('is the people on the project minus the deactivated, each once', () => {
    const project = {
      projectManager: person('pm'),
      team: [person('a')],
      onProject: [person('pm'), person('a'), person('gone', true), person('a')],
    }
    expect(assignable(project).map((p) => p.id)).toEqual(['pm', 'a'])
  })

  it('falls back to the manager and the listed team when the server sent no onProject, and to nobody for none', () => {
    expect(
      assignable({ projectManager: null, team: [person('a'), person('b', true)], onProject: undefined as never }).map(
        (p) => p.id,
      ),
    ).toEqual(['a'])
    expect(assignable({ projectManager: null, team: [], onProject: [] })).toEqual([])
  })
})

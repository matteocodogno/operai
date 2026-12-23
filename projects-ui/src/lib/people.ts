import { strings } from '../strings'
import { peopleOnProject } from './recordHours'
import type { Person, Project } from './types'

/** How a person reads: the live name, the account state, and "(You)" for the signed-in user. */
export function personName(person: Person | null, currentUserId: string | null = null): string {
  if (person === null) return strings.common.none
  if (person.deleted) return strings.people.deleted
  const name = person.name ?? strings.people.picker.noName
  return person.id === currentUserId ? `${name} (${strings.people.you})` : name
}

/**
 * Who a person can be chosen among on a project (tasks AC-3.1, teams AC-5.2; the desk's default assignee, AC-1.1): the
 * people `onProject` names, minus the deactivated. A project from a deal has no project manager until its ops-manager
 * picks one (specs/20261103-projects-handoff D42): then only the others. The task form and the desk card share it.
 */
export const assignable = (project: Pick<Project, 'projectManager' | 'team' | 'onProject'>): Person[] =>
  peopleOnProject(project).filter((person) => !person.deleted)

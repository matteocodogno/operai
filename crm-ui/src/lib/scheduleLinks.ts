/**
 * "Schedule meeting" from a CRM task (specs/20261126-meeting-scheduling AC-1.2, AC-1.8): the schedule page belongs to
 * Meetings, at `/meetings/schedule`, outside this router's basepath, so the action is a plain anchor the shell routes.
 * The host is the task's parent: its deal, else its company (a pre-sales task); a task with neither offers nothing.
 */
import * as session from 'shell/session'
import type { Activity } from './types'

/**
 * `originApp` of a scheduled meeting: the task's own store. The origin task is an activities-api task id (plan § Tasks);
 * Meetings reads only `originTask`, `originApp` just names where that id lives.
 */
export const SCHEDULE_ORIGIN_APP = 'activities'

/** The task's parent as a meeting host: its deal, else its company; null when it has neither (A5). */
export const scheduleHostOf = (activity: Activity): { hostType: 'deal' | 'company'; hostId: string } | null => {
  const dealId = activity.deal?.id
  if (typeof dealId === 'string' && dealId !== '') return { hostType: 'deal', hostId: dealId }
  const companyId = activity.company?.id
  if (typeof companyId === 'string' && companyId !== '') return { hostType: 'company', hostId: companyId }
  return null
}

/**
 * The schedule page for a task (AC-1.2): `?hostApp&hostType&hostId&title&originApp&originTask` (design § Routes), the
 * title the task's own subject. Null for anything that is not a task, or a task with no parent: no action then.
 */
export const scheduleMeetingHref = (activity: Activity): string | null => {
  if (activity.task === null) return null
  const host = scheduleHostOf(activity)
  if (host === null) return null
  const params = new URLSearchParams({ hostApp: 'crm', hostType: host.hostType, hostId: host.hostId })
  if (activity.subject.trim() !== '') params.set('title', activity.subject.trim())
  params.set('originApp', SCHEDULE_ORIGIN_APP)
  params.set('originTask', activity.id)
  return `/meetings/schedule?${params.toString()}`
}

/**
 * UX gating only (meetings-api decides): who holds `meetings:access` is offered "Schedule meeting". Anything that
 * cannot say so (no permissions from the shell) reads as "no": the action stays absent.
 */
export const useCanScheduleMeetings = (): boolean => {
  try {
    return session.usePermissions().permissions.some((p) => p.resource === 'meetings' && p.action === 'access')
  } catch {
    return false
  }
}

import type { Entity, ProjectState, ProjectType } from './types'

export const ENTITIES: readonly Entity[] = ['welld_ch', 'welld_it']
export const PROJECT_TYPES: readonly ProjectType[] = ['t_and_m', 'fixed_price', 'maintenance', 'saas', 'internal']
export const PROJECT_STATES = ['planned', 'active', 'on_hold', 'closed', 'cancelled'] as const

/** Client projects have exactly one company of their own, `saas` included (one project per licence, D40); `internal` has none. */
export const CLIENT_TYPES: readonly ProjectType[] = ['t_and_m', 'fixed_price', 'maintenance', 'saas']

export const isClientType = (type: ProjectType): boolean => CLIENT_TYPES.includes(type)

/** The two final states: such a project takes no new task and no desk change but a deactivation (specs/20261221-service-desk D32). */
export const isClosedState = (state: ProjectState): boolean => state === 'closed' || state === 'cancelled'

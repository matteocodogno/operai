/**
 * @vitest-environment jsdom
 *
 * The ticket in the drawer (specs/20261221-service-desk AC-6.3, AC-2.9, design S8): a Ticket badge before the state, and
 * "Ticket owner" as the first fact — the entry's name, else its email; "Former guest" for an erased one; a wording of its
 * own for an owner that could not be read (never an empty value). The same drawer on My tasks. A task has no such row.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { projectTask } from '../test-support/fakeApi'
import type { MyTask } from '../lib/activitiesApi'
import { strings } from '../strings'

vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 1, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch: vi.fn(),
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada' } } }),
}))

// The drawer's project fact is a router Link; this test renders the drawer alone.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <a className={className} href="/p1">
      {children}
    </a>
  ),
}))

import TaskDrawer from './TaskDrawer'

afterEach(cleanup)

const noop = () => undefined

const owner = (over: Record<string, unknown>) => ({
  ticket: { owner: { guestId: 'g1', state: 'listed', name: 'Gina Guest', email: 'gina@client.example', ...over } },
})

const renderDrawer = (over: Record<string, unknown> | null, mode: 'project' | 'my' = 'project') => {
  render(
    <TaskDrawer
      task={projectTask('t1', { subject: 'Printer down', ...(over ?? {}) }) as unknown as MyTask}
      mode={mode}
      currentUserId="u-ada"
      testIdPrefix="project-task"
      notice={null}
      onDismissNotice={noop}
      onClose={noop}
      onWritten={noop}
      onDeleted={noop}
      onStale={noop}
    />,
  )
  return within(screen.getByTestId('project-task-t1-details'))
}

const ownerValue = () => screen.getByTestId('project-task-t1-fact-ticketOwner').nextElementSibling?.textContent

describe('the ticket owner fact', () => {
  it('shows the Ticket badge and the owner’s name first', () => {
    const view = renderDrawer(owner({}))
    expect(view.getByTestId('project-task-t1-ticket').textContent).toBe('Ticket')
    expect(screen.getByTestId('project-task-t1-fact-ticketOwner').textContent).toBe(strings.tasks.ticket.owner)
    expect(ownerValue()).toBe('Gina Guest')
    const terms = [...screen.getByTestId('project-task-t1-details').querySelectorAll('dt')]
    expect(terms[0]?.dataset.testid).toBe('project-task-t1-fact-ticketOwner')
  })

  it('shows the email when the entry has no name (AC-2.9)', () => {
    renderDrawer(owner({ name: null }))
    expect(ownerValue()).toBe('gina@client.example')
  })

  it('treats a blank name as no name', () => {
    renderDrawer(owner({ name: '  ' }))
    expect(ownerValue()).toBe('gina@client.example')
  })

  it('shows a removed guest like a listed one: no marker, the ticket is unchanged (AC-1.8, AC-2.7)', () => {
    renderDrawer(owner({ state: 'removed' }))
    expect(ownerValue()).toBe('Gina Guest')
  })

  it('says "Former guest" for an erased owner, whatever the wire carries', () => {
    renderDrawer(owner({ state: 'erased', name: null, email: null }))
    expect(ownerValue()).toBe('Former guest')
  })

  it('says the owner could not be read, never an empty value, for an unknown one', () => {
    renderDrawer(owner({ state: 'unknown', name: null, email: null }))
    expect(ownerValue()).toBe('Owner could not be read')
  })

  it('never leaves the value empty for a listed owner that arrives with neither name nor email', () => {
    renderDrawer(owner({ name: null, email: null }))
    expect(ownerValue()).toBe('Owner could not be read')
  })

  it('is the same drawer on My tasks, with the project fact after the owner', () => {
    renderDrawer(owner({}), 'my')
    expect(ownerValue()).toBe('Gina Guest')
    const terms = [...screen.getByTestId('project-task-t1-details').querySelectorAll('dt')].map(
      (dt) => dt.dataset.testid,
    )
    expect(terms.indexOf('project-task-t1-fact-ticketOwner')).toBeLessThan(
      terms.indexOf('project-task-t1-fact-project'),
    )
  })

  it('has no ticket badge and no owner row for a task', () => {
    const view = renderDrawer({ ticket: null })
    expect(view.queryByTestId('project-task-t1-ticket')).toBeNull()
    expect(screen.queryByTestId('project-task-t1-fact-ticketOwner')).toBeNull()
  })
})

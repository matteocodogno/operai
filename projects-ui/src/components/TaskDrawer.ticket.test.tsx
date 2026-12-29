/**
 * @vitest-environment jsdom
 *
 * The ticket in the drawer (specs/20261221-service-desk AC-6.3, AC-2.9, design S8): a Ticket badge before the state, and
 * "Ticket owner" as the first fact — the entry's name, else its email; "Former guest" for an erased one; a wording of its
 * own for an owner that could not be read (never an empty value). The same drawer on My tasks. A task has no such row.
 *
 * And what the portal adds to it (specs/20261221-service-desk-portal design W4): the note that the desk's guests read a
 * ticket, a ticket a guest opened that has no author, "From a guest" on a file a guest uploaded, and the delete
 * confirmation that says guests lose it too.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { projectTask } from '../test-support/fakeApi'
import type { MyTask } from '../lib/activitiesApi'
import { strings } from '../strings'
import { tasks as taskStrings } from '../strings/tasks'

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

const renderDrawer = (
  over: Record<string, unknown> | null,
  mode: 'project' | 'my' = 'project',
  { task = {}, editable = false }: { task?: Record<string, unknown>; editable?: boolean } = {},
) => {
  render(
    <TaskDrawer
      task={projectTask('t1', { subject: 'Printer down', ...(over ?? {}) }, task) as unknown as MyTask}
      mode={mode}
      currentUserId="u-ada"
      testIdPrefix="project-task"
      notice={null}
      onDismissNotice={noop}
      onClose={noop}
      onWritten={noop}
      onDeleted={noop}
      onStale={noop}
      onEdit={editable ? noop : undefined}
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

// specs/20261221-service-desk-portal, design W4.
const NOTE = 'The desk’s guests see this ticket’s title, description and files.'
const note = () => screen.queryByTestId('project-task-t1-guests-see')

describe('the note that guests read a ticket (AC-4.4, design W4)', () => {
  it('has the words of design § Copy, in both languages', () => {
    expect(taskStrings.en.ticket.guestsSee).toBe(NOTE)
    expect(taskStrings.it.ticket.guestsSee).toBe(
      'Gli ospiti del desk vedono titolo, descrizione e file di questo ticket.',
    )
    expect(taskStrings.en.ticket.fromGuest).toBe('From a guest')
    expect(taskStrings.it.ticket.fromGuest).toBe('Da un ospite')
    expect(taskStrings.en.ticket.deleteNote).toBe('The desk’s guests will no longer see it.')
    expect(taskStrings.it.ticket.deleteNote).toBe('Gli ospiti del desk non lo vedranno più.')
  })

  it.each(['project', 'my'] as const)('is shown on a ticket, above its facts, on the %s drawer', (mode) => {
    renderDrawer(owner({}), mode)
    const line = note()!
    expect(line.textContent).toBe(NOTE)
    expect(line.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    // Text, not a control: nothing to tab to.
    expect(line.getAttribute('tabindex')).toBeNull()
    expect(line.querySelector('a, button, [tabindex]')).toBeNull()
    const facts = screen.getByTestId('project-task-t1-details').querySelector('dl')!
    expect(line.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each([
    ['an internal task', { ticket: null }],
    ['a task from a server that predates tickets', {}],
  ])('is not shown on %s', (_name, over) => {
    renderDrawer(over)
    expect(note()).toBeNull()
  })
})

describe('a ticket a guest opened has no author (AC-5.1)', () => {
  it.each(['listed', 'erased', 'unknown'] as const)('shows its %s owner and no author', (state) => {
    renderDrawer({ ...owner({ state }), author: null, may: { edit: true, delete: true, complete: true } })
    expect(ownerValue()).toBeTruthy()
    const facts = [...screen.getByTestId('project-task-t1-details').querySelectorAll('dt')].map(
      (dt) => dt.dataset.testid,
    )
    expect(facts).toEqual([
      'project-task-t1-fact-ticketOwner',
      'project-task-t1-fact-due',
      'project-task-t1-fact-assignee',
    ])
  })

  it('renders on My tasks too', () => {
    renderDrawer({ ...owner({}), author: null }, 'my')
    expect(ownerValue()).toBe('Gina Guest')
  })
})

const file = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: 'attachment',
  fileName: `${id}.pdf`,
  contentType: 'application/pdf',
  sizeBytes: 2048,
  uploadedBy: { id: 'u-ada', name: 'Ada Lovelace', status: 'active' },
  uploadedByGuest: false,
  createdAt: '2026-12-01T09:00:00.000Z',
  ...over,
})
const row = (id: string) => screen.getByTestId(`project-task-t1-description-files-item-${id}`)

describe('“From a guest” on a file a guest uploaded (design W4, R-T16)', () => {
  it('follows the size on the guest’s file, and is not on a colleague’s', () => {
    renderDrawer(owner({}), 'project', {
      task: { files: [file('theirs', { uploadedBy: null, uploadedByGuest: true }), file('ours')] },
    })
    const ours = row('ours').textContent!
    expect(ours).not.toContain('From a guest')
    expect(row('theirs').textContent).toBe(`${ours.replace('ours.pdf', 'theirs.pdf')} · From a guest`)
    // The row's own download button is as before: the words are text beside it.
    expect(within(row('theirs')).getByRole('button', { name: 'Download theirs.pdf' })).toBeTruthy()
    expect(screen.getByTestId('project-task-t1-details').textContent!.match(/From a guest/g)).toHaveLength(1)
  })

  it('is not shown for a server that does not say who uploaded as a guest', () => {
    renderDrawer(owner({}), 'project', { task: { files: [file('old', { uploadedByGuest: undefined })] } })
    expect(row('old').textContent).not.toContain('From a guest')
  })
})

describe('deleting a ticket says guests lose it (AC-6.8)', () => {
  const confirmation = (over: Record<string, unknown>) => {
    renderDrawer(over, 'project', { editable: true })
    fireEvent.click(screen.getByTestId('project-task-t1-delete'))
    return screen.getByRole('alertdialog').textContent!
  }

  it('adds the sentence for a ticket', () => {
    expect(confirmation(owner({}))).toContain(`${strings.tasks.deleteDialog.body} ${strings.tasks.ticket.deleteNote}`)
  })

  it('does not for an internal task', () => {
    const text = confirmation({ ticket: null })
    expect(text).toContain(strings.tasks.deleteDialog.body)
    expect(text).not.toContain(strings.tasks.ticket.deleteNote)
  })
})

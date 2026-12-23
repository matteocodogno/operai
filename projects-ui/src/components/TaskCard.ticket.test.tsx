/**
 * @vitest-environment jsdom
 *
 * The ticket mark on a card (specs/20261221-service-desk AC-6.1, design S7): a "Ticket" badge first in the card's top row
 * on a project's board and on My tasks, none on an internal task; the card's accessible name says "ticket" right after
 * the subject; the card never shows the owner (design-system § Board: the owner is the drawer's).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { projectTask } from '../test-support/fakeApi'
import type { MyTask } from '../lib/activitiesApi'
import { strings } from '../strings'
import TaskCard from './TaskCard'
import { taskCardLabel } from './TaskModel'

afterEach(cleanup)

export const ticketOwner = (over: Record<string, unknown> = {}) => ({
  owner: { guestId: 'g1', state: 'listed', name: 'Gina Guest', email: 'gina@client.example', ...over },
})

const ticket = () => projectTask('t1', { subject: 'Printer down', ticket: ticketOwner() }) as unknown as MyTask
const internal = () => projectTask('t2', { subject: 'Plan sprint', ticket: null }) as unknown as MyTask
const older = () => projectTask('t3', { subject: 'Old server' }) as unknown as MyTask

describe('the Ticket badge on a card', () => {
  it('marks a ticket on the project board', () => {
    render(<TaskCard task={ticket()} mode="project" currentUserId="u-ada" />)
    expect(screen.getByTestId('task-card-ticket-t1').textContent).toBe(strings.badges.ticket)
  })

  it('marks a ticket on My tasks, with its project context', () => {
    render(<TaskCard task={ticket()} mode="my" currentUserId="u-ada" />)
    expect(screen.getByTestId('task-card-ticket-t1').textContent).toBe('Ticket')
    expect(screen.getByText('Intranet')).toBeTruthy()
  })

  it('does not mark an internal task, nor a task from a server that sends no ticket member', () => {
    render(<TaskCard task={internal()} mode="project" currentUserId="u-ada" />)
    expect(screen.queryByText('Ticket')).toBeNull()
    cleanup()
    render(<TaskCard task={older()} mode="my" currentUserId="u-ada" />)
    expect(screen.queryByText('Ticket')).toBeNull()
  })

  it('never shows the owner on the card', () => {
    render(<TaskCard task={ticket()} mode="project" currentUserId="u-ada" />)
    expect(screen.queryByText(/Gina/)).toBeNull()
    expect(document.body.textContent).not.toContain('client.example')
  })
})

describe('the card’s accessible name', () => {
  it('says ticket right after the subject, only for a ticket', () => {
    expect(taskCardLabel(ticket(), 'project', 'u-ada').startsWith('Printer down, ticket, ')).toBe(true)
    expect(taskCardLabel(internal(), 'project', 'u-ada')).not.toContain(strings.tasks.ticket.cardLabel)
  })

  it('does not carry the owner', () => {
    expect(taskCardLabel(ticket(), 'my', 'u-ada')).not.toMatch(/Gina|client\.example/)
  })
})

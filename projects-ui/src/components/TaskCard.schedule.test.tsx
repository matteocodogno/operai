/**
 * @vitest-environment jsdom
 *
 * The compact card's meeting hint (specs/20261126-meeting-scheduling AC-6.6): the date-time of the next meeting still
 * on, never a title, never a link or anything focusable; none for a task without meetings or with only cancelled ones.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { formatDateTime } from '@operai/ui'
import { projectTask, scheduledMeeting } from '../test-support/fakeApi'
import type { MyTask } from '../lib/activitiesApi'
import { strings } from '../strings'
import TaskCard from './TaskCard'
import { taskCardLabel } from './TaskModel'

const D1 = '2026-12-01T09:00:00.000Z'
const D2 = '2026-12-03T14:30:00.000Z'

const taskWith = (scheduledMeetings?: unknown[]) =>
  projectTask('t1', { subject: 'Kick-off', ...(scheduledMeetings ? { scheduledMeetings } : {}) }) as unknown as MyTask

afterEach(cleanup)

describe('TaskCard meeting hint', () => {
  it('shows the earliest meeting that is still on, as a date-time only', () => {
    const task = taskWith([scheduledMeeting('m2', D2), scheduledMeeting('m0', '2026-11-30T08:00:00.000Z', true), scheduledMeeting('m1', D1)])
    render(<TaskCard task={task} mode="project" currentUserId="u-ada" />)
    const hint = screen.getByTestId('task-card-meeting-t1')
    expect(hint.textContent).toBe(strings.tasks.row.scheduledMeeting(formatDateTime(D1)))
    expect(hint.querySelector('a, button, [tabindex]')).toBeNull()
  })

  it('shows nothing without meetings, or with only cancelled ones', () => {
    render(<TaskCard task={taskWith()} mode="project" currentUserId="u-ada" />)
    expect(screen.queryByTestId('task-card-meeting-t1')).toBeNull()
    cleanup()
    render(<TaskCard task={taskWith([scheduledMeeting('m1', D1, true)])} mode="project" currentUserId="u-ada" />)
    expect(screen.queryByTestId('task-card-meeting-t1')).toBeNull()
  })

  it('is part of the card’s accessible name, which the card is the only reader of', () => {
    const label = taskCardLabel(taskWith([scheduledMeeting('m1', D1)]), 'project', 'u-ada')
    expect(label).toContain(strings.tasks.row.scheduledMeeting(formatDateTime(D1)))
    expect(taskCardLabel(taskWith(), 'project', 'u-ada')).not.toContain(strings.tasks.row.scheduledMeeting(''))
  })
})

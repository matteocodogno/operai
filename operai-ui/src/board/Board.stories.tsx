import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { action } from 'storybook/actions'
import { Button } from '../components/Button'
import { Board } from './Board'
import type { BoardLane } from './Board'

/**
 * Cards in lanes, moved between lanes by dragging: a pipeline's stages, a list of tasks by status. Pointer: press and
 * move 8 px; a click opens the card. Keyboard: Tab to a card, Space picks it up, ←/→ jump a lane, Space drops, Escape
 * cancels, Enter opens. A lane that does not accept the dragged card is dimmed. The board only reports a drop
 * (`onMove`); the app writes and re-renders. Ships from `@operai/ui/board` because it needs `@dnd-kit/core`.
 */
const meta = {
  title: 'Components/Board',
  component: Board,
  tags: ['autodocs'],
  parameters: { controls: { disable: true } },
} satisfies Meta<typeof Board>
export default meta

type Story = StoryObj

type Status = 'open' | 'in_progress' | 'done'
type Task = { id: string; title: string; status: Status; due?: string; blocked?: boolean }

const TASKS: Task[] = [
  { id: '1', title: 'Collect the requirements', status: 'open', due: '12.12.2026' },
  { id: '2', title: 'Set up the staging environment', status: 'open', blocked: true },
  { id: '3', title: 'Draft the data model', status: 'in_progress', due: '05.12.2026' },
  { id: '4', title: 'Kick-off meeting', status: 'done' },
]

const COPY = {
  label: 'Tasks',
  dragInstructions: 'Press Space to pick up a task, the arrows to move it, Space to drop it, Escape to cancel.',
  picked: (task: string, lane: string) => `Picked up ${task}, in ${lane}.`,
  over: (task: string, lane: string) => `${task} is over ${lane}.`,
  dropped: (task: string, lane: string) => `${task} moved to ${lane}.`,
  cancelled: (task: string) => `${task} was not moved.`,
}

function TaskBoard() {
  const [tasks, setTasks] = useState(TASKS)
  const lanes: BoardLane<Status>[] = [
    { id: 'open', title: 'Open', label: 'Open tasks', empty: 'No open tasks' },
    { id: 'in_progress', title: 'In progress', label: 'Tasks in progress', empty: 'Nothing in progress' },
    { id: 'done', title: 'Done', label: 'Done tasks', empty: 'Nothing done in the last 30 days' },
  ].map((lane) => ({ ...lane, count: tasks.filter((task) => task.status === lane.id).length }) as BoardLane<Status>)
  return (
    <Board<Task, Status>
      lanes={lanes}
      items={tasks}
      idOf={(task) => task.id}
      laneOf={(task) => task.status}
      titleOf={(task) => task.title}
      canDrag={(task) => !task.blocked}
      onMove={(moved, status) =>
        setTasks((all) => all.map((task) => (task.id === moved.id ? { ...task, status } : task)))
      }
      onOpen={() => undefined}
      copy={COPY}
      renderCard={(task) => (
        <>
          <span className="text-sm font-medium">{task.title}</span>
          <span className="text-xs text-soft">{task.blocked ? 'Blocked' : (task.due ?? 'No due date')}</span>
        </>
      )}
    />
  )
}

export const Tasks: Story = { render: () => <TaskBoard /> }

const MANY: Task[] = [
  ...Array.from({ length: 20 }, (_, index): Task => ({
    id: `o${index + 1}`,
    title: `Open task ${index + 1}`,
    status: 'open',
    due: index % 3 === 0 ? undefined : `${String((index % 28) + 1).padStart(2, '0')}.12.2026`,
  })),
  { id: 'p1', title: 'Draft the data model', status: 'in_progress', due: '05.12.2026' },
  { id: 'p2', title: 'Review the estimate', status: 'in_progress' },
  { id: 'd1', title: 'Kick-off meeting', status: 'done' },
  { id: 'd2', title: 'Sign the order', status: 'done' },
]

function BoundedBoard() {
  const [tasks, setTasks] = useState(MANY)
  const count = (status: Status) => tasks.filter((task) => task.status === status).length
  const lanes: BoardLane<Status>[] = [
    { id: 'open', title: 'Open', count: count('open'), label: 'Open tasks', empty: 'No open tasks' },
    {
      id: 'in_progress',
      title: 'In progress',
      count: count('in_progress'),
      label: 'Tasks in progress',
      empty: 'Nothing in progress',
    },
    {
      id: 'done',
      title: 'Done',
      count: count('done'),
      label: 'Done tasks',
      empty: 'Nothing done in the last 30 days',
      header: <p className="text-xs text-soft">Done in the last 30 days</p>,
      footer: (
        <Button size="sm" variant="ghost">
          Show older
        </Button>
      ),
    },
  ]
  return (
    <div>
      <Board<Task, Status>
        bounded
        lanes={lanes}
        items={tasks}
        idOf={(task) => task.id}
        laneOf={(task) => task.status}
        titleOf={(task) => task.title}
        onMove={(moved, status, source) => {
          action('onMove')(moved.title, status, source)
          setTasks((all) => all.map((task) => (task.id === moved.id ? { ...task, status } : task)))
        }}
        onOpen={() => undefined}
        copy={COPY}
        renderCard={(task) => (
          <>
            <span className="text-sm font-medium">{task.title}</span>
            <span className="text-xs text-soft">{task.due ?? 'No due date'}</span>
          </>
        )}
      />
      <p className="mt-4 text-sm text-soft">
        A page section below the board: reached by scrolling past the board, not past every card.
      </p>
    </div>
  )
}

/**
 * `bounded`: each lane's card list is at most `min(34rem, 60vh)` and scrolls; the title, count, header note and footer
 * stay in view. Open holds 20 cards. Check: the next card shows partly under the last full one, the focus ring of the
 * first and last card is whole, Tab goes card to card (no stop on the list itself), the wheel scrolls the list and
 * then the page. `onMove` logs how a card was dropped (`pointer` or `keyboard`) in the Actions panel.
 */
export const Bounded: Story = { render: () => <BoundedBoard /> }

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Card, VisuallyHidden } from '@operai/ui'
import { listProjectTasks } from '../lib/activitiesApi'
import type { DeskView } from '../lib/deskApi'
import { isClosedState } from '../lib/domain'
import type { Project } from '../lib/types'
import type { ResourceState } from '../hooks/useResource'
import { useTaskLists } from '../hooks/useTaskLists'
import type { TaskLister } from '../hooks/useTaskLists'
import { strings } from '../strings'
import TaskBoard from './TaskBoard'
import TaskFormDialog from './TaskFormDialog'

/**
 * TasksCard — the project's tasks on the project page (US-3, F1, F4, F5) as a board: Open, In progress and Done (the
 * last 30 days, older on demand), each task a card that opens its drawer (`TaskBoard`). It loads on its own, so the
 * rest of the page never waits for it. "Add task" is the only inferred permission (no task view exists to carry `may`
 * when the list is empty): a manager of the project's entity, on a project that is not closed or cancelled (AC-3.8).
 * Every action in a task's drawer, and every drag, follows the task's own `may` flags.
 */
export default function TasksCard({
  project,
  canManage,
  currentUserId,
  showTicketFilter = false,
  desk,
}: {
  project: Pick<Project, 'id' | 'state' | 'projectManager' | 'team' | 'onProject' | 'onProjectComplete'>
  canManage: boolean
  currentUserId: string | null
  /** Offer "Tickets only" (design S9): the page decides it from the project's type and the desk it already read (`ticketFilterShown`). */
  showTicketFilter?: boolean
  /** The page's one desk read: "Ticket for" in the Add task form (design S10). Absent, a new task cannot be opened as a ticket. */
  desk?: ResourceState<DeskView | null>
}) {
  const t = strings.tasks
  const [saved, setSaved] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const writable = !isClosedState(project.state)
  const canAdd = canManage && writable

  // Nothing is cached across visits: a new visit, or another project, reads afresh; a re-read after a write keeps the
  // cards on screen (specs/20261116-record-hours-in-place design S3, plan G1).
  // "Tickets only" lives in this component's memory only, so it is off on every new visit (D-4); a filter on a desk the page
  // learns does not exist is not applied (`showTicketFilter`), so the board never stays narrowed by a control nobody sees.
  const [ticketChoice, setTicketChoice] = useState(false)
  const ticketsOnly = showTicketFilter && ticketChoice
  const list = useCallback<TaskLister>(
    (query, init) => listProjectTasks(project.id, ticketsOnly ? { ...query, ticket: 'only' } : query, init),
    [project.id, ticketsOnly],
  )
  const lists = useTaskLists(list)

  // The polite line after the lists were read for a change of the filter, never on a first read or a re-read after a write.
  const [announce, setAnnounce] = useState<'only' | 'all' | null>(null)
  const changed = useRef(false)
  const ready = lists.active.status === 'ready' && lists.done.status === 'ready'
  useEffect(() => {
    if (changed.current && ready) {
      changed.current = false
      setAnnounce(ticketsOnly ? 'only' : 'all')
    }
  }, [ready, ticketsOnly])

  return (
    <Card
      title={t.title}
      data-testid="project-tasks"
      action={
        canAdd && (
          <Button size="sm" aria-haspopup="dialog" onClick={() => setAdding(true)} data-testid="project-tasks-add">
            {t.add}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {!writable && <p className="text-sm text-soft">{t.closedNote}</p>}
        {showTicketFilter && (
          <div className="flex items-center gap-2">
            <input
              id={`${project.id}-tickets-only`}
              type="checkbox"
              checked={ticketChoice}
              onChange={(event) => {
                changed.current = true
                setAnnounce(null)
                setTicketChoice(event.target.checked)
              }}
              data-testid="project-tasks-tickets-only"
            />
            <label htmlFor={`${project.id}-tickets-only`} className="text-sm text-text">
              {t.ticket.filter}
            </label>
          </div>
        )}
        <VisuallyHidden live data-testid="project-tasks-filter-status">
          {announce === 'only' ? t.ticket.showingOnly : announce === 'all' ? t.ticket.showingAll : ''}
        </VisuallyHidden>
        <TaskBoard
          mode="project"
          lists={lists}
          currentUserId={currentUserId}
          testIdBase="project-tasks"
          cardTestIdPrefix="project-task"
          emptyOpen={ticketsOnly ? t.ticket.emptyOpen : canAdd ? t.emptyOpenManager : t.emptyOpen}
          ticketsOnly={ticketsOnly}
          saved={saved}
          onSaved={setSaved}
          renderEdit={({ task, onCancel, onSaved, onHostReadOnly }) => (
            <TaskFormDialog
              project={project}
              task={task}
              currentUserId={currentUserId}
              onCancel={onCancel}
              onSaved={onSaved}
              onHostReadOnly={onHostReadOnly}
            />
          )}
        />
      </div>
      {adding && (
        <TaskFormDialog
          project={project}
          currentUserId={currentUserId}
          desk={desk}
          onCancel={() => setAdding(false)}
          onSaved={(message) => {
            setAdding(false)
            // A plain task added while the filter is on is not on the board: say so rather than seem to lose it (design S9).
            setSaved(ticketsOnly && message === t.saved.added ? t.ticket.addedNotShown : message)
            lists.reload()
          }}
          onHostReadOnly={lists.reload}
        />
      )}
    </Card>
  )
}

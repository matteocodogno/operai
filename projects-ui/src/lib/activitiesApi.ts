/**
 * activitiesApi — typed calls for the activities-api routes projects-ui uses
 * (specs/20261110-activities, plan § API contracts): the tasks of one project, and
 * create / edit / delete / complete / reopen for a project task.
 *
 * Same transport as projectsApi (`requestJson` → `shell/session`'s `apiFetch`,
 * Problem JSON → `ApiError`), against the activities origin the shell exposes
 * (`getActivitiesApiBaseUrl()`, T15). There is no `If-Match` here: activities-api
 * keeps crm-api's last-write-wins on activities (plan D-7). Authorization is the
 * server's: every task view carries `may {edit, delete, complete}`, the UI never
 * infers them.
 */
import { getActivitiesApiBaseUrl } from 'shell/session'
import type { RichTextDoc } from '@operai/ui/rich-text'
import { query, requestJson } from './api'
import type { Page } from './types'

type Init = { signal?: AbortSignal }

/** A user as activities-api reports them, resolved live and failing soft (ADR 20260807-live-identity-resolution-by-id-fail-soft). */
export type PersonRef = {
  id: string
  name: string | null
  status: 'active' | 'deleted' | 'unknown' | 'system'
}

export type TaskBlockerRef = { id: string; subject: string; completed: boolean }

/** An image or attachment of a task, stored in activities-api's bucket (ADR 20261113-task-description-files-in-activities-api-bucket). */
export type TaskFile = {
  id: string
  kind: 'image' | 'attachment'
  fileName: string
  contentType: string
  sizeBytes: number
  /** The colleague who uploaded it; null when a guest did (specs/20261221-service-desk-portal). */
  uploadedBy: PersonRef | null
  /** A guest uploaded it; which guest is never said here. Absent from an older server. */
  uploadedByGuest?: boolean
  createdAt: string
}

export type TaskDetails = {
  /** The task's rich description (TipTap JSON), or null. Absent from an older server. */
  description?: RichTextDoc | null
  /** Its stored images and attachments, oldest first. Absent from an older server. */
  files?: TaskFile[]
  dueDate: string | null
  assignee: PersonRef | null
  /** `open`, `in_progress` or `done`. Absent from an older server: derive it from `completedAt`. */
  status?: 'open' | 'in_progress' | 'done'
  /** When and by whom it was started; null unless in progress. Absent from an older server. */
  startedAt?: string | null
  startedBy?: PersonRef | null
  completedAt: string | null
  completedBy: PersonRef | null
  /** The tasks it waits on; `blocked` while any of them is open (AC-4.2). */
  blockedBy?: TaskBlockerRef[]
  blocked?: boolean
}

/**
 * A ticket's owner as activities-api reports it (specs/20261221-service-desk plan § API contracts, AC-6.3): the guest's id
 * and a state, with the name and email the desk's list holds for it. `removed` is a guest taken off the list (or a
 * deactivated desk): its entry still labels the ticket. `erased` carries neither name nor email, `unknown` is a desk that
 * could not be read. The email is personal data: shown in the drawer, never logged and never put in a test id or a URL.
 */
export type TicketOwner = {
  guestId: string
  state: 'listed' | 'removed' | 'erased' | 'unknown'
  name: string | null
  email: string | null
}

/** `null` for an internal task; absent from an older server (read as `null`). */
export type TaskTicket = { owner: TicketOwner }

/** What the caller may do with one task, computed by the server for this caller (design G4). */
export type TaskMay = { edit: boolean; delete: boolean; complete: boolean }

/** One project task: the `ActivityView` of an `operational` activity (plan § API contracts). */
export type ProjectTask = {
  id: string
  kind: 'operational'
  type: 'task'
  /** The task's title. */
  subject: string
  body: string | null
  /** Pre-sales tasks only carry `author`/`sales_team`; project tasks are always `everyone`. */
  detailsVisibility?: 'everyone' | 'sales_team' | 'author'
  /** True when the caller may not see the details: description and files are withheld. */
  detailsHidden?: boolean
  occurredAt: string
  project: { id: string; name: string | null } | null
  /** Null on a ticket a guest or an application opened (specs/20261221-service-desk-portal): no colleague wrote it. */
  author: PersonRef | null
  participants?: PersonRef[]
  task: TaskDetails
  /** Set for a ticket (AC-6.1). */
  ticket?: TaskTicket | null
  may: TaskMay
  createdAt: string
  updatedAt: string
}

/** `open` lists the tasks in progress too; `in_progress` only those. */
export type TaskStatus = 'open' | 'in_progress' | 'done'

/**
 * `completedSince` (ISO 8601 date-time) narrows `status=done` to the tasks completed from then on; an older server
 * ignores it and answers every done task.
 */
export type ProjectTaskQuery = {
  status: TaskStatus
  page?: number
  pageSize?: number
  completedSince?: string
  /** `only` narrows a project's board to tickets (AC-6.2); absent lists every task. */
  ticket?: 'only'
}

/** A CRM company reference on a pre-sales task; `name` is null when the CRM no longer returns it. */
export type CompanyRef = { id: string; name: string | null }

/**
 * One pre-sales task as My tasks lists it (AC-7.2): the `ActivityView` of a CRM
 * activity with a task. It has a company instead of a project; the project module
 * only marks it done / not done and links to the CRM (AC-7.3).
 */
export type PreSalesTask = Omit<ProjectTask, 'kind' | 'project'> & {
  kind: 'pre_sales'
  project?: null
  company: CompanyRef | null
  deal?: { id: string; title: string | null } | null
}

/** A row of My tasks: either kind, told apart by `kind`. */
export type MyTask = ProjectTask | PreSalesTask

/** `unavailable` names the hosts whose items were left out because they could not be resolved (AC-7.5). */
export type MyTasksPage = Page<MyTask> & { unavailable?: string[] }

export type MyTasksQuery = ProjectTaskQuery

const activityPath = (id: string) => `/activities/${encodeURIComponent(id)}`

const send = <T>(path: string, method: string, body?: unknown): Promise<T> =>
  requestJson<T>(getActivitiesApiBaseUrl(), path, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })

/**
 * The tasks of one project (AC-3.4): open ones earliest due first and no due date last,
 * done ones most recent first — the order is the server's, the page never sorts.
 */
export const listProjectTasks = (projectId: string, params: ProjectTaskQuery, init?: Init) =>
  requestJson<Page<ProjectTask>>(getActivitiesApiBaseUrl(), `/tasks${query({ projectId, ...params })}`, init)

/**
 * The caller's tasks of both kinds in one list (AC-7.2): assigned to them or where they
 * take part, in the order of AC-3.4. A host the server could not resolve is left out and
 * named in `unavailable`; a host the caller cannot read contributes nothing and says nothing (AC-7.4).
 */
export const listMyTasks = (params: MyTasksQuery, init?: Init) =>
  requestJson<MyTasksPage>(
    getActivitiesApiBaseUrl(),
    `/tasks${query({ kind: 'all', assignee: 'me', ...params })}`,
    init,
  )

export type CreateTaskInput = {
  type: 'task'
  projectId: string
  subject: string
  dueDate: string | null
  /** Left out, the task is assigned to its author (AC-3.1). */
  assigneeUserId?: string
  /** The whole set of tasks this one waits on (AC-4.1). */
  blockedByIds: string[]
  /** The whole set of colleagues who take part (AC-5.1). */
  participantIds: string[]
  /** The rich description (ADR 20261113-task-description-files-in-activities-api-bucket); it may show only images the task already has. */
  description?: RichTextDoc | null
  /**
   * Opens the task as this guest's ticket (specs/20261221-service-desk AC-6.5): a guest on THAT project's desk, chosen when
   * the task is created. There is no such member on an update, the mark never changes (AC-6.6). 422 `field_not_allowed`,
   * 422 `guest_not_on_desk`, 503 `host_unavailable`.
   */
  ticketOwnerGuestId?: string
}

export type UpdateTaskInput = {
  subject: string
  description?: RichTextDoc | null
  dueDate: string | null
  /** Resent unchanged, an assignee who has left the team is accepted (AC-3.7). */
  assigneeUserId?: string
  blockedByIds: string[]
  participantIds: string[]
}

export const createTask = (input: CreateTaskInput) => send<ProjectTask>('/activities', 'POST', input)
export const updateTask = (id: string, input: Partial<UpdateTaskInput>) =>
  send<ProjectTask>(activityPath(id), 'PATCH', input)
export const deleteTask = (id: string) => send<void>(activityPath(id), 'DELETE')
/** Done (`completed: true`) or not done (reopen); assignee or manager, also on a closed project (AC-3.3, AC-3.8). */
export const setTaskCompleted = (id: string, completed: boolean) =>
  send<ProjectTask>(`${activityPath(id)}/${completed ? 'complete' : 'reopen'}`, 'POST')
/** Start an open task (anyone who may complete it); a blocked one is refused like complete. */
export const startTask = (id: string) => send<ProjectTask>(`${activityPath(id)}/start`, 'POST')
/** Stop a task in progress: it is open again. */
export const stopTask = (id: string) => send<ProjectTask>(`${activityPath(id)}/stop`, 'POST')

// ─── A task's files (ADR 20261113-task-description-files-in-activities-api-bucket) ───────────────────────────────────────────────
// Two phases: activities-api mints a presigned POST, the browser sends the bytes straight to the
// bucket (plain `fetch`: the bucket is not an API origin and never sees the Bearer token), then confirms.

export type TaskFileUpload = { fileId: string; upload: { url: string; fields: Record<string, string> } }

const filesPath = (activityId: string) => `${activityPath(activityId)}/files`

export const startTaskFile = (
  activityId: string,
  input: { kind: TaskFile['kind']; fileName: string; contentType: string; sizeBytes: number },
) => send<TaskFileUpload>(filesPath(activityId), 'POST', input)
export const confirmTaskFile = (activityId: string, fileId: string) =>
  send<TaskFile>(`${filesPath(activityId)}/${encodeURIComponent(fileId)}/confirm`, 'POST')
export const getTaskFileUrl = (activityId: string, fileId: string) =>
  requestJson<{ url: string; expiresAt: string }>(
    getActivitiesApiBaseUrl(),
    `${filesPath(activityId)}/${encodeURIComponent(fileId)}/url`,
  )
export const deleteTaskFile = (activityId: string, fileId: string) =>
  send<void>(`${filesPath(activityId)}/${encodeURIComponent(fileId)}`, 'DELETE')

/** The presigned POST of a started upload: the fields first, the file last. */
export async function postToBucket(upload: TaskFileUpload['upload'], file: Blob): Promise<void> {
  const form = new FormData()
  for (const [name, value] of Object.entries(upload.fields)) form.append(name, value)
  form.append('file', file)
  const response = await fetch(upload.url, { method: 'POST', body: form })
  if (!response.ok) throw new Error(`bucket upload failed: ${response.status}`)
}

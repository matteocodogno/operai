import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  PageHeader,
  Pagination,
  StatePanel,
  StatusBadge,
  buttonClassName,
  formatDateTime,
} from '@operai/ui'
import type { DataTableColumn } from '@operai/ui'
import { LoadFailure, Loading, Saved } from '../components/LoadState'
import { useCapabilityHints } from '../hooks/useCapabilityHints'
import { useResource } from '../hooks/useResource'
import { describeHost, hostNames, suiteLinkProps, useHosts } from '../lib/hostLinks'
import { createFolder, deleteFolder, fileMeeting, listFolders, listMeetings, renameFolder } from '../lib/meetingsApi'
import { errorMessage } from '../lib/errors'
import { FolderNameDialog } from '../components/folders/FolderNameDialog'
import { ManageFoldersDialog } from '../components/folders/ManageFoldersDialog'
import ScheduledBadge from '../components/meeting/ScheduledBadge'
import { MEETING_STATUS_MEANING } from '../lib/statusMeanings'
import type { DerivedStatus, HostInfo, MeetingFolder, MeetingRow } from '../lib/types'
import { strings } from '../strings'

export type MeetingsListPageProps = {
  /** `true` in `./MyMeetings` (identity-scoped entry, no tool frame), `false` in `./App` (design.md S1). */
  mine: boolean
}

const PAGE_SIZE = 25
/** A pause in typing this long searches (design.md S1); Enter searches at once. */
const SEARCH_DEBOUNCE_MS = 300

// `cancelled` is a status of a scheduled meeting whose event was cancelled; the filter sends `status=cancelled` (AC-6.1, AC-10.2).
const STATUSES: readonly DerivedStatus[] = [
  'draft',
  'recording',
  'interrupted',
  'processing',
  'ready',
  'failed',
  'cancelled',
]

type Filters = {
  q: string
  role: '' | 'creator' | 'participant'
  status: '' | DerivedStatus
  hostApp: string
  /** '' = every meeting, 'none' = filed nowhere, else one of the person's folder ids (ADR 20261113-personal-meeting-folders). */
  folder: string
  page: number
}

const NO_FILTERS: Filters = { q: '', role: '', status: '', hostApp: '', folder: '', page: 1 }

type FolderDialog =
  { kind: 'create' } | { kind: 'rename'; folder: MeetingFolder } | { kind: 'delete'; folder: MeetingFolder }

/** One option per registered app (an app may register several entity kinds), labelled in the page language. */
const hostAppOptions = (hosts: HostInfo[] | null) => {
  const seen = new Map<string, string>()
  for (const host of hosts ?? []) {
    if (!seen.has(host.app)) seen.set(host.app, hostNames(hosts, host.app, host.entityType).app)
  }
  return Array.from(seen, ([value, label]) => ({ value, label }))
}

/**
 * The Date column: a scheduled meeting shows its planned start and, under it, the `ScheduledBadge`
 * (design.md S3); any other meeting keeps the date it started. A row flagged scheduled whose planned
 * start is missing falls back to `startsAt` and still carries the badge.
 */
function DateCell({ row }: { row: MeetingRow }) {
  if (!row.scheduled) return <>{formatDateTime(row.startsAt)}</>
  return (
    <div className="flex flex-col items-start gap-1">
      <span>{formatDateTime(row.plannedStart ?? row.startsAt)}</span>
      <ScheduledBadge />
    </div>
  )
}

function HostCell({ row, hosts }: { row: MeetingRow; hosts: HostInfo[] | null }) {
  if (row.host === null) return <>{strings.list.host.standalone}</>
  const host = describeHost(row.host, hosts)
  if (host.kind === 'missing') return <span className="text-soft">{strings.list.host.missing}</span>
  if (host.kind === 'plain') return <>{host.text}</>
  return (
    <a className="link" {...suiteLinkProps(host.href)}>
      {host.text}
    </a>
  )
}

/**
 * The meetings list, for both entries (specs/20261104-meetings S1, T55): what the caller created or
 * takes part in, newest first, 25 per page, filtered on the server. `./MyMeetings` shows it with no
 * tool frame, so its links to the tool (New meeting, Templates) go through the shell's router.
 *
 * A self-scoped read: it survives an `auth` outage, so there is no 503 state here; the host labels
 * are decoration and degrade silently.
 */
export default function MeetingsListPage({ mine }: MeetingsListPageProps) {
  const t = strings.list
  const { canUseMeetings } = useCapabilityHints()
  const hosts = useHosts()
  const searchId = useId()
  const searchRef = useRef<HTMLInputElement>(null)
  const roleId = useId()
  const statusId = useId()
  const hostAppId = useId()
  const folderId = useId()

  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [searchText, setSearchText] = useState('')
  const [knownTotal, setKnownTotal] = useState(0)
  // The meeting page navigates here with `meetingDeleted` in the history state after a delete.
  const deleted = useRouterState({
    select: (state) => (state.location.state as { meetingDeleted?: boolean } | undefined)?.meetingDeleted === true,
  })
  const [notice, setNotice] = useState<string | null>(deleted ? t.deleted : null)
  const [failure, setFailure] = useState<string | null>(null)
  const [dialog, setDialog] = useState<FolderDialog | null>(null)
  // The folder list stays open behind a rename, delete or create started from it (dialogs stack).
  const [managing, setManaging] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  // The person's own folders (ADR 20261113-personal-meeting-folders). A convenience: when they cannot be loaded, the list works without them.
  const foldersResource = useResource(
    useCallback((signal: AbortSignal) => listFolders({ signal }), []),
    { cacheKey: 'folders' },
  )
  const folders = foldersResource.status === 'ready' ? (foldersResource.data?.items ?? []) : null

  // Typing searches after a pause; the applied value is what the request carries.
  const typed = searchText.trim()
  useEffect(() => {
    if (typed === filters.q) return
    const timer = setTimeout(() => setFilters((current) => ({ ...current, q: typed, page: 1 })), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [typed, filters.q])

  const { q, role, status, hostApp, folder, page } = filters
  const fetcher = useCallback(
    (signal: AbortSignal) =>
      listMeetings(
        {
          q,
          page,
          ...(role ? { role } : {}),
          ...(status ? { status } : {}),
          ...(hostApp ? { hostApp } : {}),
          ...(folder ? { folder } : {}),
        },
        { signal },
      ),
    [q, role, status, hostApp, folder, page],
  )
  // Remembered per entry and filter set: coming back, or reloading after a move, never blanks the table.
  const resource = useResource(fetcher, {
    cacheKey: `meetings:${mine ? 'mine' : 'app'}:${JSON.stringify([q, role, status, hostApp, folder, page])}`,
  })

  // The pager outlives a page change (focus stays on the button just pressed), so the last total is kept.
  if (resource.status === 'ready' && resource.data !== null && resource.data.total !== knownTotal) {
    setKnownTotal(resource.data.total)
  }

  const change = (patch: Partial<Filters>) => setFilters((current) => ({ ...current, ...patch, page: 1 }))
  const search = (event: FormEvent) => {
    event.preventDefault()
    change({ q: typed })
  }
  const clear = () => {
    setSearchText('')
    setFilters(NO_FILTERS)
    // The button that was pressed (in the filter card or in the empty state) is about to unmount;
    // the search field is the first filter and always there, so focus goes there, not to <body>.
    searchRef.current?.focus()
  }
  const filtered = q !== '' || role !== '' || status !== '' || hostApp !== '' || folder !== ''
  const selectedFolder = folders?.find((f) => f.id === folder) ?? null

  const announce = (message: string) => {
    setFailure(null)
    setNotice(message)
  }

  const move = async (row: MeetingRow, target: string) => {
    const next = target === '' ? null : target
    try {
      await fileMeeting(row.id, next)
      const name = folders?.find((f) => f.id === next)?.name
      announce(name ? strings.folders.moved(row.title, name) : strings.folders.removed(row.title))
      resource.retry()
      foldersResource.retry()
    } catch {
      setNotice(null)
      setFailure(strings.folders.moveFailed(row.title))
    }
  }

  const saveFolder = async (name: string) => {
    if (dialog?.kind === 'rename') {
      const renamed = await renameFolder(dialog.folder.id, name)
      announce(strings.folders.renameDialog.done(renamed.name))
    } else {
      const created = await createFolder(name)
      announce(strings.folders.create.done(created.name))
    }
    setDialog(null)
    foldersResource.retry()
  }

  const removeFolder = async (target: MeetingFolder) => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteFolder(target.id)
      setDialog(null)
      announce(strings.folders.deleteDialog.done(target.name))
      if (folder === target.id) change({ folder: '' })
      else resource.retry()
      foldersResource.retry()
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  const columns: DataTableColumn<MeetingRow>[] = [
    {
      id: 'title',
      header: t.table.title,
      rowHeader: true,
      render: (row) => (
        <Link to="/m/$id" params={{ id: row.id }} className="link">
          {row.title}
        </Link>
      ),
    },
    { id: 'date', header: t.table.date, render: (row) => <DateCell row={row} /> },
    { id: 'format', header: t.table.format, render: (row) => t.format[row.format] },
    { id: 'host', header: t.table.host, render: (row) => <HostCell row={row} hosts={hosts} /> },
    {
      id: 'status',
      header: t.table.status,
      render: (row) => (
        <StatusBadge status={MEETING_STATUS_MEANING[row.status]}>
          {strings.common.status.meeting[row.status]}
        </StatusBadge>
      ),
    },
    { id: 'role', header: t.table.role, render: (row) => <Badge>{t.role[row.role]}</Badge> },
    ...(folders === null
      ? []
      : [
          {
            id: 'folder',
            header: strings.folders.column,
            render: (row: MeetingRow) => (
              <select
                aria-label={strings.folders.rowLabel(row.title)}
                value={row.folderId ?? ''}
                onChange={(event) => void move(row, event.target.value)}
                data-testid={`meetings-list-folder-${row.id}`}
              >
                <option value="">{strings.folders.noFolder}</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            ),
          },
        ]),
  ]

  const actions = canUseMeetings ? (
    mine ? (
      <>
        <a className={buttonClassName({ variant: 'secondary' })} {...suiteLinkProps('/meetings/templates')}>
          {strings.nav.tabs.templates}
        </a>
        <a className={buttonClassName({ variant: 'primary' })} {...suiteLinkProps('/meetings/new')}>
          {t.newMeeting}
        </a>
      </>
    ) : (
      <Link to="/new" className={buttonClassName({ variant: 'primary' })}>
        {t.newMeeting}
      </Link>
    )
  ) : undefined

  const results = () => {
    if (resource.status === 'loading') return <Loading label={t.loading} />
    if (resource.status === 'error') return <LoadFailure error={resource.error} onRetry={resource.retry} />
    const items = resource.data?.items ?? []
    if (items.length === 0) {
      return filtered ? (
        <StatePanel
          title={t.empty.filtered.title}
          testId="meetings-list-empty-filtered"
          action={
            <Button variant="secondary" onClick={clear} data-testid="meetings-list-empty-clear">
              {t.filters.clear}
            </Button>
          }
        >
          {t.empty.filtered.body}
        </StatePanel>
      ) : (
        <StatePanel title={t.empty.none.title} testId="meetings-list-empty">
          {t.empty.none.body}
        </StatePanel>
      )
    }
    return (
      <DataTable
        caption={t.table.caption}
        columns={columns}
        rows={items}
        getRowKey={(row) => row.id}
        interactiveRows
        testId="meetings-list-table"
        rowTestIdPrefix="meetings-list-row"
      />
    )
  }

  return (
    <section aria-labelledby="meetings-list-page-heading" data-testid="meetings-list-page">
      <PageHeader title={mine ? t.myHeading : t.heading} titleId="meetings-list-page-heading" actions={actions} />
      <div className="flex flex-col gap-4">
        {notice !== null && <Saved message={notice} onDismiss={() => setNotice(null)} />}
        {failure !== null && (
          <Banner tone="danger" compact onDismiss={() => setFailure(null)} dismissLabel={strings.folders.dismiss}>
            {failure}
          </Banner>
        )}
        <Card>
          <form role="search" aria-label={t.filters.title} onSubmit={search} className="flex flex-wrap items-end gap-3">
            {folders !== null && (
              <div className="flex flex-col gap-1">
                <label htmlFor={folderId} className="field-label">
                  {strings.folders.filter}
                </label>
                <select
                  id={folderId}
                  value={folder}
                  onChange={(event) => change({ folder: event.target.value })}
                  data-testid="meetings-list-folder-filter"
                >
                  <option value="">{strings.folders.all}</option>
                  <option value="none">{strings.folders.none}</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {strings.folders.option(f.name, f.meetingCount)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex min-w-48 flex-1 flex-col gap-1">
              <label htmlFor={searchId} className="field-label">
                {t.filters.search}
              </label>
              <input
                id={searchId}
                ref={searchRef}
                type="search"
                value={searchText}
                placeholder={t.filters.searchPlaceholder}
                onChange={(event) => setSearchText(event.target.value)}
                data-testid="meetings-list-search"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={roleId} className="field-label">
                {t.filters.role}
              </label>
              <select
                id={roleId}
                value={role}
                onChange={(event) => change({ role: event.target.value as Filters['role'] })}
              >
                <option value="">{t.filters.all}</option>
                <option value="creator">{t.role.creator}</option>
                <option value="participant">{t.role.participant}</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={statusId} className="field-label">
                {t.filters.status}
              </label>
              <select
                id={statusId}
                value={status}
                onChange={(event) => change({ status: event.target.value as Filters['status'] })}
              >
                <option value="">{t.filters.all}</option>
                {STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {strings.common.status.meeting[value]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={hostAppId} className="field-label">
                {t.filters.hostApp}
              </label>
              <select id={hostAppId} value={hostApp} onChange={(event) => change({ hostApp: event.target.value })}>
                <option value="">{t.filters.all}</option>
                {hostAppOptions(hosts).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            {(filtered || searchText !== '') && (
              <Button variant="ghost" onClick={clear} data-testid="meetings-list-clear">
                {t.filters.clear}
              </Button>
            )}
          </form>
          {folders !== null && (
            <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="meetings-list-folder-actions">
              <Button
                size="sm"
                aria-haspopup="dialog"
                onClick={() => setDialog({ kind: 'create' })}
                data-testid="meetings-list-folder-new"
              >
                {strings.folders.newFolder}
              </Button>
              {folders.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-haspopup="dialog"
                  onClick={() => setManaging(true)}
                  data-testid="meetings-list-folder-manage"
                >
                  {strings.folders.manage}
                </Button>
              )}
              {selectedFolder !== null && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-haspopup="dialog"
                    onClick={() => setDialog({ kind: 'rename', folder: selectedFolder })}
                    data-testid="meetings-list-folder-rename"
                  >
                    {strings.folders.rename}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-haspopup="dialog"
                    onClick={() => {
                      setDeleteError(null)
                      setDialog({ kind: 'delete', folder: selectedFolder })
                    }}
                    data-testid="meetings-list-folder-delete"
                  >
                    {strings.folders.delete}
                  </Button>
                </>
              )}
            </div>
          )}
        </Card>

        {managing && folders !== null && (
          <ManageFoldersDialog
            folders={folders}
            onCreate={() => setDialog({ kind: 'create' })}
            onRename={(target) => setDialog({ kind: 'rename', folder: target })}
            onDelete={(target) => {
              setDeleteError(null)
              setDialog({ kind: 'delete', folder: target })
            }}
            onClose={() => setManaging(false)}
          />
        )}
        {(dialog?.kind === 'create' || dialog?.kind === 'rename') && (
          <FolderNameDialog
            mode={dialog.kind}
            initialName={dialog.kind === 'rename' ? dialog.folder.name : ''}
            onSave={saveFolder}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'delete' && (
          <ConfirmDialog
            title={strings.folders.deleteDialog.title(dialog.folder.name)}
            confirmLabel={strings.folders.deleteDialog.confirm}
            busyLabel={strings.folders.deleteDialog.busy}
            cancelLabel={strings.folders.cancel}
            closeLabel={strings.folders.cancel}
            busy={deleting}
            error={deleteError}
            onConfirm={() => void removeFolder(dialog.folder)}
            onCancel={() => setDialog(null)}
            testIdPrefix="folder-delete"
          >
            {strings.folders.deleteDialog.body}
          </ConfirmDialog>
        )}

        {results()}

        {knownTotal > PAGE_SIZE && resource.status !== 'error' && (
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={knownTotal}
            onPageChange={(next) => setFilters((current) => ({ ...current, page: next }))}
            label={t.pagination.label}
            previousLabel={t.pagination.previous}
            nextLabel={t.pagination.next}
            status={(s) => t.pagination.status(s.page, s.totalPages, s.rangeStart, s.rangeEnd, s.total)}
            testId="meetings-list-pagination"
          />
        )}
      </div>
    </section>
  )
}

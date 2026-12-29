/**
 * The files of a ticket that was just created, on their way to the bucket (R-B4). The files live here, in memory,
 * above the pages: the form that chose them is gone by the time they are sent. One file at a time; what did not
 * arrive stays listed until it does, or until the guest leaves it out.
 */
import { createContext, useContext, useSyncExternalStore } from 'react'
import { ApiError } from './api'
import type { Session } from './session'
import { fileStepPath, postToBucket, readUpload } from './ticketWrites'
import type { ChosenFile, Upload } from './types'

/** A link lasts 60 s: one held this long is renewed before it is used. */
const LINK_HELD_MS = 45_000

/** Why a run stopped before its last file, or null. */
export type Stopped =
  | { kind: 'rate'; minutes: number | null }
  | { kind: 'storage' }
  | { kind: 'expired' }
  | { kind: 'not_open' }
  /** The session, the desk or the ticket is gone: another part of the page says so. */
  | { kind: 'halt' }

type Item = ChosenFile & { done: boolean; link?: Upload & { at: number } }

export type Run = {
  items: Item[]
  /** `n` of `total` while it runs, null once it has ended with files left. */
  progress: { n: number; total: number } | null
  stopped: Stopped | null
}

export type TicketUploads = {
  notice: 'sent' | 'already' | null
  run: Run | null
  /** Counts the runs that ended: the ticket is read again after each. */
  rounds: number
}

const NOTHING: TicketUploads = { notice: null, run: null, rounds: 0 }

type Target = { deskId: string; ticketId: string; request: Session['request'] }

export type Created = Target & {
  /** Declared files the ticket does not hold yet. */
  files: ChosenFile[]
  /** The links that came with the answer; a file without one asks for it. */
  links: Upload[]
  notice: 'sent' | 'already' | null
}

function stopOf(error: unknown): Stopped | null {
  if (!(error instanceof ApiError)) return null
  const { status, code } = error
  if (status === 429) {
    const { retryAfterSeconds: wait } = error
    return { kind: 'rate', minutes: wait === undefined ? null : Math.max(1, Math.ceil(wait / 60)) }
  }
  if (code === 'storage_unavailable' || code === 'storage_unconfigured') return { kind: 'storage' }
  if (code === 'upload_expired') return { kind: 'expired' }
  if (code === 'project_not_open') return { kind: 'not_open' }
  if (status === 401 || code === 'no_desk' || code === 'desk_not_found' || code === 'ticket_not_found') {
    return { kind: 'halt' }
  }
  return null
}

const alreadyStored = (error: unknown) => error instanceof ApiError && error.code === 'already_stored'

/** A new link, or null when the file turns out to be stored. */
async function renew({ deskId, ticketId, request }: Target, fileId: string) {
  try {
    const path = fileStepPath(deskId, ticketId, fileId, 'upload')
    return { ...readUpload(await request(path, { method: 'POST' })), at: Date.now() }
  } catch (error) {
    if (alreadyStored(error)) return null
    throw error
  }
}

/** One file, from link to confirm. Throws when it did not arrive. */
async function sendFile(target: Target, item: Item, wanted: () => boolean): Promise<void> {
  let link = item.link && Date.now() - item.link.at < LINK_HELD_MS ? item.link : await renew(target, item.fileId)
  if (!link || !wanted()) return
  try {
    await postToBucket(link, item.file)
  } catch {
    // Refused, or cut: once more, with a new link.
    if (!wanted()) return
    link = await renew(target, item.fileId)
    if (!link || !wanted()) return
    await postToBucket(link, item.file)
  }
  if (!wanted()) return
  try {
    await target.request(fileStepPath(target.deskId, target.ticketId, item.fileId, 'confirm'), { method: 'POST' })
  } catch (error) {
    if (!alreadyStored(error)) throw error
  }
}

export function createUploadStore() {
  const entries = new Map<string, TicketUploads>()
  /** The run that may still write, per ticket: dropping it stops the loop at its next step. */
  const owners = new Map<string, object>()
  const listeners = new Set<() => void>()

  const get = (key: string) => entries.get(key) ?? NOTHING
  const set = (key: string, change: Partial<TicketUploads>) => {
    entries.set(key, { ...get(key), ...change })
    listeners.forEach((listener) => listener())
  }

  async function run(key: string, target: Target, items: Item[], notice: TicketUploads['notice']) {
    const owner = {}
    owners.set(key, owner)
    const wanted = () => owners.get(key) === owner
    const todo = items.filter((item) => !item.done)
    let stopped: Stopped | null = null
    for (const [index, item] of todo.entries()) {
      set(key, { run: { items: [...items], progress: { n: index + 1, total: todo.length }, stopped: null } })
      try {
        await sendFile(target, item, wanted)
        item.done = true
      } catch (error) {
        stopped = stopOf(error)
      }
      // A link is for one try: the next one asks again.
      item.link = undefined
      if (!wanted()) return
      if (stopped) break
    }
    const complete = items.every((item) => item.done)
    set(key, {
      run: complete ? null : { items: [...items], progress: null, stopped },
      notice: complete ? (notice ?? get(key).notice) : get(key).notice,
      rounds: get(key).rounds + 1,
    })
  }

  return {
    get,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** True while some file of some ticket has not arrived and was not left out. */
    outstanding: () => [...entries.values()].some((entry) => entry.run !== null),
    created(key: string, { files, links, notice, ...target }: Created) {
      if (files.length === 0) return set(key, { notice })
      const at = Date.now()
      const items = files.map((file): Item => {
        const link = links.find((link) => link.fileId === file.fileId)
        return { ...file, done: false, ...(link && { link: { ...link, at } }) }
      })
      // "Already sent" is true at once; "sent" only when every file is there.
      if (notice === 'already') set(key, { notice })
      void run(key, target, items, notice)
    },
    retry(key: string, target: Target) {
      const { run: current } = get(key)
      if (current && !current.progress) void run(key, target, current.items, 'sent')
    },
    drop(key: string) {
      owners.delete(key)
      if (get(key).run) set(key, { run: null })
    },
    clearNotice(key: string) {
      if (get(key).notice) set(key, { notice: null })
    },
    clear() {
      owners.clear()
      entries.clear()
      listeners.forEach((listener) => listener())
    },
  }
}

export type UploadStore = ReturnType<typeof createUploadStore>

export const UploadsContext = createContext<UploadStore | null>(null)

export function useUploadStore(): UploadStore {
  const store = useContext(UploadsContext)
  if (!store) throw new Error('useUploadStore needs an UploadsProvider')
  return store
}

/** Whose ticket: another address signing in on this page sees nothing of the last one's files. */
export const uploadsKey = (email: string, deskId: string, ticketId: string) => `${email}/${deskId}/${ticketId}`

export function useTicketUploads(key: string): TicketUploads {
  const store = useUploadStore()
  return useSyncExternalStore(store.subscribe, () => store.get(key))
}

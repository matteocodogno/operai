/**
 * Fixtures for specs/20261221-service-desk T14 (shell/e2e/service-desk.spec.ts).
 *
 * Setup and out-of-band verification go through the real REST APIs with a seeded admin session; everything a journey asserts
 * about what a person sees or does is driven through the browser. Every record is the run's own (`E2E service desk …`).
 */
import type { Locator, Page } from '@playwright/test'
import type { SeededSession } from './adminSession'
import { ACTIVITIES_API_URL, PROJECTS_API_URL, apiCall, type ApiResult, type ProjectRow } from './activitiesFixtures'

type Json = Record<string, unknown>

/** A client project (a CRM company, so it may have a service desk) whose project manager is `projectManagerId`. */
export async function createClientProjectViaApi(
  admin: SeededSession,
  input: { name: string; companyId: string; projectManagerId: string },
): Promise<ProjectRow> {
  const result = await apiCall<ProjectRow & Json>(PROJECTS_API_URL, admin, 'POST', '/projects', {
    name: input.name,
    type: 'saas',
    entity: 'welld_ch',
    companyId: input.companyId,
    projectManagerId: input.projectManagerId,
  })
  if (result.status !== 201 && result.status !== 200) {
    throw new Error(
      `[serviceDeskFixtures] POST /projects -> ${result.status}: ${JSON.stringify(result.body).slice(0, 400)}`,
    )
  }
  return result.body
}

export interface DeskEntryRow {
  guestId: string
  email: string
  name: string | null
}

/** The project's desk as projects-api states it (`null` when it has none). */
export async function getDeskViaApi(
  admin: SeededSession,
  projectId: string,
): Promise<{ active: boolean; version: number; guests: DeskEntryRow[] } | null> {
  const result = await apiCall<{ active: boolean; version: number; guests: DeskEntryRow[] }>(
    PROJECTS_API_URL,
    admin,
    'GET',
    `/projects/${projectId}/desk`,
  )
  if (result.status === 404) return null
  if (result.status !== 200) throw new Error(`[serviceDeskFixtures] GET desk -> ${result.status}`)
  return result.body
}

/** Makes `blockerId` a blocker of `taskId` (the server then refuses to start `taskId`). */
export function blockTaskViaApi(admin: SeededSession, taskId: string, blockerId: string): Promise<ApiResult> {
  return apiCall(ACTIVITIES_API_URL, admin, 'PATCH', `/activities/${encodeURIComponent(taskId)}`, {
    blockedByIds: [blockerId],
  })
}

/** A task's status as the server lists it (`open`, `in_progress` or `done`); `null` when it is not in the project's lists. */
export async function taskStatusViaApi(
  admin: SeededSession,
  projectId: string,
  taskId: string,
): Promise<'open' | 'in_progress' | 'done' | null> {
  for (const status of ['open', 'done'] as const) {
    const result = await apiCall<{ items: { id: string; task: { status?: string; completedAt: string | null } }[] }>(
      ACTIVITIES_API_URL,
      admin,
      'GET',
      `/tasks?projectId=${encodeURIComponent(projectId)}&status=${status}&pageSize=100`,
    )
    const hit = result.body.items.find((task) => task.id === taskId)
    if (hit)
      return (
        (hit.task.status as 'open' | 'in_progress' | 'done' | undefined) ?? (hit.task.completedAt ? 'done' : 'open')
      )
  }
  return null
}

// ─── Geometry (a real browser only: jsdom lays nothing out) ─────────────────────────────────────────────────────────

/**
 * What the page's scroll positions are: the page, the board sideways and each lane's list. The suite's pages scroll in the
 * shell's `<main>` (the frame is `h-screen overflow-hidden`), never in the window, so "the page" is `<main>`'s `scrollTop`.
 */
export interface ScrollState {
  scrollY: number
  boardScrollLeft: number
  lists: Record<'open' | 'in_progress' | 'done', number>
}

export const laneList = (page: Page, lane: 'open' | 'in_progress' | 'done'): Locator =>
  page.getByTestId(`project-tasks-lane-${lane}`).locator('ul.board-cards')

export const board = (page: Page): Locator => page.getByTestId('project-tasks-board')

export function scrollState(page: Page): Promise<ScrollState> {
  return page.evaluate(() => {
    const top = (lane: string): number =>
      document.querySelector<HTMLElement>(`[data-testid="project-tasks-lane-${lane}"] ul.board-cards`)?.scrollTop ?? -1
    const boardEl = document.querySelector<HTMLElement>('[data-testid="project-tasks-board"]')
    return {
      scrollY: document.querySelector('main')?.scrollTop ?? -1,
      boardScrollLeft: boardEl?.scrollLeft ?? -1,
      lists: { open: top('open'), in_progress: top('in_progress'), done: top('done') },
    }
  })
}

/** How far (px) the card's box lies inside the list's visible box (`clientTop` etc. counted): the smallest of the four margins. */
export async function marginInList(list: Locator, card: Locator): Promise<number> {
  const handle = await card.elementHandle({ timeout: 10_000 })
  if (handle === null) return Number.NaN
  return list.evaluate((ul, cardEl) => {
    const c = (cardEl as HTMLElement).getBoundingClientRect()
    const l = ul.getBoundingClientRect()
    const top = l.top + ul.clientTop
    const left = l.left + ul.clientLeft
    const bottom = top + ul.clientHeight
    const right = left + ul.clientWidth
    return Math.min(c.top - top, bottom - c.bottom, c.left - left, right - c.right)
  }, handle)
}

/** Sets a list's scroll position (the page is not touched). */
export function setListScroll(list: Locator, to: number | 'end'): Promise<number> {
  return list.evaluate((ul, target) => {
    ul.scrollTop = target === 'end' ? ul.scrollHeight : target
    return ul.scrollTop
  }, to)
}

/** Scrolls a list the least needed to show a card wholly (6 px of room), without touching the page. */
export async function showInList(list: Locator, card: Locator): Promise<void> {
  const handle = await card.elementHandle({ timeout: 10_000 })
  await list.evaluate((ul, cardEl) => {
    const c = (cardEl as HTMLElement).getBoundingClientRect()
    const l = ul.getBoundingClientRect()
    if (c.top < l.top + 6) ul.scrollTop -= l.top + 6 - c.top
    else if (c.bottom > l.bottom - 6) ul.scrollTop += c.bottom - (l.bottom - 6)
  }, handle)
}

/** Records a list's `scrollTop` on every animation frame until `stop()` is awaited; the distinct values seen come back. */
export async function recordScrollTop(
  page: Page,
  lane: 'open' | 'in_progress' | 'done',
): Promise<() => Promise<number[]>> {
  await page.evaluate((name) => {
    const w = window as unknown as { __sd?: { values: number[]; on: boolean } }
    const ul = document.querySelector<HTMLElement>(`[data-testid="project-tasks-lane-${name}"] ul.board-cards`)
    const rec = { values: [] as number[], on: true }
    w.__sd = rec
    const tick = () => {
      if (!rec.on) return
      if (ul) rec.values.push(ul.scrollTop)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, lane)
  return () =>
    page.evaluate(() => {
      const rec = (window as unknown as { __sd: { values: number[]; on: boolean } }).__sd
      rec.on = false
      return [...new Set(rec.values)]
    })
}

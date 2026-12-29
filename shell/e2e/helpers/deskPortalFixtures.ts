/**
 * Fixtures for specs/20261221-service-desk-portal T23: the guests' portal (desk-portal.spec.ts) and the contact journey of
 * service-desk.spec.ts.
 *
 * Desks, guests and contacts are made through the real REST APIs as a seeded admin. A guest is signed in through
 * `POST /test/desk-session` (projects-api with ENABLE_TEST_AUTH=true), which sets the real session cookie in the browser
 * context's jar. Every test has its own guest, because a guest's limits are per guest and held in projects-api's memory.
 */
import { expect, type BrowserContext, type Page, type Request } from '@playwright/test'
import type { SeededSession } from './adminSession'
import {
  ACTIVITIES_API_URL,
  CRM_API_URL,
  PROJECTS_API_URL,
  apiCall,
  createCompanyViaApi,
  type ProjectRow,
} from './activitiesFixtures'
import { createClientProjectViaApi } from './serviceDeskFixtures'

type Json = Record<string, unknown>

export const PORTAL_URL = (process.env['E2E_DESK_PORTAL_URL'] ?? 'http://localhost:5190').replace(/\/$/, '')

async function ok<T>(
  base: string,
  session: SeededSession,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const result = await apiCall<T>(base, session, method, route, body, headers)
  if (result.status < 200 || result.status >= 300) {
    throw new Error(
      `[deskPortalFixtures] ${method} ${route} -> ${result.status}: ${JSON.stringify(result.body).slice(0, 400)}`,
    )
  }
  return result.body
}

export interface Guest {
  email: string
  name: string
  guestId: string
}

export interface Desk {
  project: ProjectRow
  companyId: string
}

/** A client company, its project and an active desk whose default assignee is the admin. */
export async function createDesk(admin: SeededSession, label: string): Promise<Desk> {
  const company = await createCompanyViaApi(admin, `E2E portal company ${label}`)
  const project = await createClientProjectViaApi(admin, {
    name: `E2E portal project ${label}`,
    companyId: company.id,
    projectManagerId: admin.userId,
  })
  await ok(PROJECTS_API_URL, admin, 'POST', `/projects/${project.id}/desk`, { defaultAssigneeId: admin.userId })
  return { project, companyId: company.id }
}

export async function addGuest(admin: SeededSession, desk: Desk, label: string): Promise<Guest> {
  const email = `guest-${label}@e2e-client.test`.toLowerCase()
  const name = `E2E Guest ${label}`
  const answer = await ok<{ entry: { guestId: string } }>(
    PROJECTS_API_URL,
    admin,
    'POST',
    `/projects/${desk.project.id}/desk/guests`,
    { email, name },
  )
  return { email, name, guestId: answer.entry.guestId }
}

/** Lists a guest who is already known on another desk too. */
export async function listGuest(admin: SeededSession, desk: Desk, guest: Guest): Promise<void> {
  await ok(PROJECTS_API_URL, admin, 'POST', `/projects/${desk.project.id}/desk/guests`, {
    email: guest.email,
    name: guest.name,
  })
}

export async function setDeskTitle(admin: SeededSession, desk: Desk, title: string): Promise<void> {
  const route = `/projects/${desk.project.id}/desk`
  const { version } = await ok<{ version: number }>(PROJECTS_API_URL, admin, 'GET', route)
  await ok(PROJECTS_API_URL, admin, 'PATCH', route, { title }, { 'If-Match': `"${version}"` })
}

/** A ticket a colleague opens in Operai on a guest's behalf. */
export async function createTicketForGuest(
  admin: SeededSession & { userId: string },
  desk: Desk,
  guest: Guest,
  subject: string,
): Promise<void> {
  await ok(ACTIVITIES_API_URL, admin, 'POST', '/activities', {
    type: 'task',
    subject,
    projectId: desk.project.id,
    assigneeUserId: admin.userId,
    ticketOwnerGuestId: guest.guestId,
  })
}

export async function createContactViaApi(
  admin: SeededSession,
  input: { firstName: string; lastName: string; companyId: string; email?: string; jobTitle?: string },
): Promise<{ id: string }> {
  return ok<{ id: string }>(CRM_API_URL, admin, 'POST', '/contacts', input)
}

export async function eraseContactViaApi(admin: SeededSession, contactId: string): Promise<void> {
  await ok(CRM_API_URL, admin, 'DELETE', `/contacts/${contactId}`)
}

// ─── The guest ──────────────────────────────────────────────────────────────

/** Signs a listed guest in, without a code: the real cookie, set by projects-api into the context's own jar. */
export async function signInGuest(context: BrowserContext, guest: Pick<Guest, 'email'>): Promise<void> {
  const res = await context.request.post(`${PROJECTS_API_URL}/test/desk-session`, { data: { email: guest.email } })
  expect(res.status(), 'POST /test/desk-session (projects-api needs ENABLE_TEST_AUTH=true)').toBe(200)
}

export interface PortalDeskRow {
  id: string
  name: string
  title: string
}

/** The signed-in guest's desks, as the portal reads them. */
export async function portalDesks(context: BrowserContext): Promise<PortalDeskRow[]> {
  const res = await context.request.get(`${PROJECTS_API_URL}/portal/v1/me`)
  expect(res.status()).toBe(200)
  return ((await res.json()) as { desks: PortalDeskRow[] }).desks
}

export async function deskIdOf(context: BrowserContext, desk: Desk): Promise<string> {
  const found = (await portalDesks(context)).find((row) => row.name === desk.project.name)
  expect(found, `the guest sees the desk of ${desk.project.name}`).toBeDefined()
  return found!.id
}

export async function defaultTitle(context: BrowserContext): Promise<string> {
  const res = await context.request.get(`${PROJECTS_API_URL}/portal/v1/title`)
  return ((await res.json()) as { title: string }).title
}

/** A ticket made through the portal's own route, for journeys that do not test the form. */
export async function createTicketAsGuest(context: BrowserContext, deskId: string, title: string): Promise<string> {
  const ticketId = crypto.randomUUID()
  const res = await context.request.post(`${PROJECTS_API_URL}/portal/v1/desks/${deskId}/tickets`, {
    headers: { Origin: PORTAL_URL },
    data: { ticketId, title } satisfies Json,
  })
  expect(res.status(), await res.text()).toBeLessThan(300)
  return ticketId
}

/**
 * The code step without a mail: the portal's `POST /sign-in/verify` is answered by `POST /test/desk-session`, so whatever
 * eight digits are typed sign `guest` in. Only the check of the code is replaced; the cookie and everything after it are
 * the real ones. The code itself is proven by projects-api's own tests.
 */
export async function acceptAnyCode(page: Page, guest: Pick<Guest, 'email'>): Promise<void> {
  await page.route(`${PROJECTS_API_URL}/portal/v1/sign-in/verify`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const answer = await route.fetch({
      url: `${PROJECTS_API_URL}/test/desk-session`,
      postData: JSON.stringify({ email: guest.email }),
    })
    await route.fulfill({
      response: answer,
      headers: {
        ...answer.headers(),
        'access-control-allow-origin': PORTAL_URL,
        'access-control-allow-credentials': 'true',
      },
    })
  })
}

/**
 * Holds the next `method` request to `url` while the page waits for it, until `refuse` answers it with a problem in
 * projects-api's place. Nothing is held after that.
 */
export async function holdRequest(page: Page, method: 'POST' | 'PATCH', url: string) {
  let refuse!: (status: number, code: string, field?: string) => void
  const answered = new Promise<{ status: number; body: Json }>((resolve) => {
    refuse = (status, code, field) => resolve({ status, body: { code, ...(field && { field }) } })
  })
  let seen!: () => void
  const held = new Promise<void>((resolve) => (seen = resolve))
  // One request only. No `unroute`: taking a handler away while its request waits lets the request through.
  let taken = false
  await page.route(url, async (route) => {
    if (taken || route.request().method() !== method) return route.fallback()
    taken = true
    seen()
    const { status, body } = await answered
    await route.fulfill({
      status,
      contentType: 'application/problem+json',
      headers: { 'access-control-allow-origin': PORTAL_URL, 'access-control-allow-credentials': 'true' },
      body: JSON.stringify(body),
    })
  })
  return { held, refuse }
}

// ─── What the browser refused or asked for ──────────────────────────────────

export interface Watch {
  /** `securitypolicyviolation` events of every page of the context. */
  violations: { directive: string; blocked: string }[]
  /** Every request of the context. */
  requests: Request[]
}

export async function watchContext(context: BrowserContext): Promise<Watch> {
  const watch: Watch = { violations: [], requests: [] }
  context.on('request', (request) => watch.requests.push(request))
  await context.exposeBinding('__e2eViolation', (_source, violation: Watch['violations'][number]) => {
    watch.violations.push(violation)
  })
  await context.addInitScript(() => {
    document.addEventListener(
      'securitypolicyviolation',
      (event) => {
        const report = (window as unknown as { __e2eViolation: (v: unknown) => void }).__e2eViolation
        report({ directive: event.effectiveDirective, blocked: event.blockedURI })
      },
      true,
    )
  })
  return watch
}

export const googleRequests = (watch: Watch): string[] =>
  watch.requests
    .map((r) => r.url())
    .filter((url) => /(^|\.)(google|googleapis|gstatic)\.[a-z]+$/.test(new URL(url).hostname))

/** No sideways scroll: nothing of the page is wider than the window. */
export async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.scrollingElement!.scrollWidth - document.documentElement.clientWidth), {
      message: `${where}: the page is not wider than the window`,
      timeout: 5_000,
    })
    .toBeLessThanOrEqual(0)
}

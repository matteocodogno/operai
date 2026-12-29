/**
 * specs/20261221-service-desk-portal T23 — the guests' portal in a real browser, against the real projects-api,
 * activities-api, notify-api, crm-api and auth, with the colleague's side in the assembled shell.
 *
 * Prerequisites (on top of playwright.config.ts's):
 *   - `mise run dev`, or auth, notify-api, crm-api, projects-api, activities-api, MinIO with the activities bucket, and the
 *     desk portal on 5190 (the config builds and previews it when nothing answers there);
 *   - projects-api with `ENABLE_TEST_AUTH=true` (guests are signed in through `POST /test/desk-session`), `DESK_PORTAL_URL`
 *     naming the portal's origin, `DESK_CODE_PEPPER`, and its service client holding `emails.send desk-tickets.write`;
 * The content-policy checks need the BUILT portal (`pnpm build && pnpm preview`): the dev server sends no policy, and the
 * first test fails on it. The emailed code itself is not read here: projects-api's and notify-api's tests prove it.
 * Every record is this run's own (`E2E portal …`).
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  PROJECTS_API_URL,
  activitiesAdmin,
  apiCall,
  findProjectTaskId,
  newRunId,
  type Person,
} from './helpers/activitiesFixtures'
import { applySessionCookie } from './helpers/adminSession'
import {
  PORTAL_URL,
  acceptAnyCode,
  addGuest,
  createDesk,
  createTicketAsGuest,
  createTicketForGuest,
  defaultTitle,
  deskIdOf,
  expectNoSidewaysScroll,
  googleRequests,
  holdRequest,
  listGuest,
  portalDesks,
  setDeskTitle,
  signInGuest,
  watchContext,
  type Desk,
  type Guest,
  type Watch,
} from './helpers/deskPortalFixtures'
import { openTaskCard, taskFact, taskLane } from './helpers/taskBoard'

const runId = newRunId()
let seq = 0
const unique = (label: string): string => `${label}-${runId}-${++seq}`

/** A 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const NOTES = 'E2E portal attachment\n'

test.describe.configure({ timeout: 90_000 })

let admin: Person
let desk: Desk

test.beforeAll(async () => {
  admin = await activitiesAdmin()
  desk = await createDesk(admin, unique('main'))
})

interface Visit {
  context: BrowserContext
  page: Page
  guest: Guest
  deskId: string
  watch: Watch
}

/** A new guest of `on`, signed in, standing on the desk's tickets. */
async function visit(browser: { newContext: () => Promise<BrowserContext> }, label: string, on = desk): Promise<Visit> {
  const guest = await addGuest(admin, on, unique(label))
  const context = await browser.newContext()
  const watch = await watchContext(context)
  await signInGuest(context, guest)
  const deskId = await deskIdOf(context, on)
  const page = await context.newPage()
  await page.goto(`${PORTAL_URL}/d/${deskId}`)
  await expect(page.getByRole('heading', { level: 2, name: 'Tickets' })).toBeVisible({ timeout: 20_000 })
  return { context, page, guest, deskId, watch }
}

const privacyLink = (page: Page) => page.getByRole('contentinfo').getByRole('link', { name: /Privacy notice/ })
const frameTitle = (page: Page) => page.getByRole('banner').locator('span[translate="no"]')
const editor = (page: Page) => page.locator('main [role="textbox"][aria-multiline]')

async function pasteHtml(page: Page, html: string, text: string): Promise<void> {
  await editor(page).evaluate(
    (element, [asHtml, asText]) => {
      const data = new DataTransfer()
      data.setData('text/html', asHtml!)
      data.setData('text/plain', asText!)
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    },
    [html, text],
  )
}

async function attach(page: Page, testIdPrefix: 'new-ticket' | 'edit-ticket', name: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId(`${testIdPrefix}-files-add`).click()
  await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(NOTES) })
}

test('the portal under test is the built one, served with its content policy', async ({ request }) => {
  const response = await request.get(`${PORTAL_URL}/sign-in`)
  const policy = response.headers()['content-security-policy'] ?? ''
  expect(
    policy,
    'no content policy on this address: it is a dev server. Stop it and let playwright.config.ts build and preview the portal, or nothing here checks the policy',
  ).toContain("default-src 'self'")
  const directives = policy.split(';').map((directive) => directive.trim())
  expect(directives).toEqual(expect.arrayContaining(["script-src 'self'", "style-src 'self'", "font-src 'self'"]))
  expect(policy).not.toMatch(/unsafe|googleapis|gstatic/)
})

test('signs in, writes a ticket with pasted text, a picture and an attachment, reads it back and downloads (AC-4.1, AC-5.1, AC-3.11, AC-10.7, AC-10.9)', async ({
  browser,
}) => {
  const guest = await addGuest(admin, desk, unique('writer'))
  const context = await browser.newContext()
  const watch = await watchContext(context)
  const page = await context.newPage()
  const fallback = await defaultTitle(context)

  // AC-10.9, AC-3.11: signed out, the default title and the privacy link.
  await page.goto(`${PORTAL_URL}/sign-in`)
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
  await expect(frameTitle(page)).toHaveText(fallback)
  await expect(page).toHaveTitle(new RegExp(fallback))
  await expect(privacyLink(page)).toHaveAttribute('href', /^https:\/\//)
  await page.getByLabel('Email address').fill(guest.email)
  await acceptAnyCode(page, guest)
  await page.getByRole('button', { name: 'I already have a code' }).click()
  await page.getByLabel('Code').fill('00000000')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(new RegExp(`^${PORTAL_URL}/d/[^/]+$`), { timeout: 15_000 })
  const deskId = await deskIdOf(context, desk)
  await expect(page).toHaveURL(`${PORTAL_URL}/d/${deskId}`)
  await expect(page.getByRole('heading', { level: 1, name: desk.project.name })).toBeVisible()
  await expect(page.getByText('No tickets waiting')).toBeVisible()

  const title = `E2E portal ticket ${unique('full')}`
  await page.getByRole('link', { name: 'New ticket' }).click()
  await page.getByLabel('Title').fill(title)
  await editor(page).click()
  await page.keyboard.type('Typed by the guest. ')

  // Pasted formatted text: its inline styles are refused by the policy and dropped by the editor. Nothing else may be.
  const before = watch.violations.length
  await pasteHtml(page, '<p><span style="color:red"><b>Pasted bold</b></span> words</p>', 'Pasted bold words')
  await expect(editor(page)).toContainText('Pasted bold words')
  await expect(editor(page).locator('strong')).toHaveText('Pasted bold')
  // The one report allowed, and the proof that reports are heard at all.
  await expect.poll(() => watch.violations.length).toBeGreaterThan(before)
  const whilePasting = watch.violations.splice(before)
  expect(whilePasting.filter((v) => v.directive !== 'style-src-attr')).toEqual([])

  await page
    .locator('input[data-testid$="-image-input"]')
    .setInputFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: PNG })
  await expect(editor(page).locator('img')).toHaveCount(1)
  await attach(page, 'new-ticket', 'notes.txt')
  await expect(page.getByText('notes.txt')).toBeVisible()
  await page.getByRole('button', { name: 'Send ticket' }).click()

  // AC-5.1: the ticket is there, open, with the text, the picture and the attachment.
  await expect(page).toHaveURL(new RegExp(`/d/${deskId}/t/`), { timeout: 20_000 })
  await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible()
  await expect(page.getByText('Ticket sent.')).toBeVisible({ timeout: 30_000 })
  const main = page.getByRole('main')
  await expect(main).toContainText('Typed by the guest.')
  await expect(main).toContainText('Pasted bold words')
  await expect(main.getByText('Open', { exact: true })).toBeVisible()
  const picture = main.locator('article img')
  await expect
    .poll(() => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth), { timeout: 20_000 })
    .toBe(1)
  // AC-10.7, AC-3.11: the desk's title (none of its own: the default) and the privacy link on a ticket too.
  await expect(frameTitle(page)).toHaveText(fallback)
  await expect(privacyLink(page)).toBeVisible()

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download notes.txt' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('notes.txt')
  const stream = await file.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  expect(Buffer.concat(chunks).toString()).toBe(NOTES)

  // AC-4.1: every ticket of the desk, with title, state and date, whoever opened it.
  const other = await addGuest(admin, desk, unique('other'))
  const otherContext = await browser.newContext()
  await signInGuest(otherContext, other)
  const theirs = `E2E portal other guest ${unique('theirs')}`
  await createTicketAsGuest(otherContext, deskId, theirs)
  await otherContext.close()
  const fromWellD = `E2E portal opened by wellD ${unique('welld')}`
  await createTicketForGuest(admin, desk, guest, fromWellD)
  await page.getByRole('link', { name: 'Back to tickets' }).click()
  const rows = page.getByRole('main')
  await expect(rows.getByRole('link', { name: new RegExp(title) })).toContainText(/Opened \d{2}\.\d{2}\.\d{4} by you/)
  await expect(rows.getByRole('link', { name: new RegExp(title) })).toContainText('Open')
  await expect(rows.getByRole('link', { name: new RegExp(theirs) })).toContainText(other.name)
  await expect(rows.getByRole('link', { name: new RegExp(fromWellD) })).toContainText('Open')

  // Its own fonts, from its own origin; no Google host; nothing the policy refused.
  const fonts = watch.requests.filter((r) => r.resourceType() === 'font')
  // All three families of the design system, by the file each came from.
  const families = new Set(fonts.map((r) => /(dm-sans|dm-mono|syne)[^/]*$/i.exec(r.url())?.[1]?.toLowerCase()))
  expect([...families].filter(Boolean).sort()).toEqual(['dm-mono', 'dm-sans', 'syne'])
  expect(fonts.filter((r) => !r.url().startsWith(PORTAL_URL)).map((r) => r.url())).toEqual([])
  expect(googleRequests(watch)).toEqual([])
  expect(watch.violations).toEqual([])
  await context.close()
})

test('the colleague starts the ticket in Operai and the guest sees In progress after a reload (AC-6.7); the drawer on a narrow window', async ({
  browser,
}) => {
  const { context, page, guest, deskId, watch } = await visit(browser, 'progress')
  const title = `E2E portal progress ${unique('t')}`
  await page.getByRole('link', { name: 'New ticket' }).click()
  await page.getByLabel('Title').fill(title)
  await attach(page, 'new-ticket', 'from-guest.txt')
  await page.getByRole('button', { name: 'Send ticket' }).click()
  await expect(page.getByText('Ticket sent.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  const url = page.url()

  const staff = await browser.newContext({ viewport: { width: 390, height: 780 } })
  await applySessionCookie(staff, admin)
  const operai = await staff.newPage()
  const taskId = await findProjectTaskId(admin, desk.project.id, title)
  await operai.goto(`/projects/${desk.project.id}`)
  await expect(taskLane(operai, 'project-tasks', 'open').getByTestId(`project-task-${taskId}`)).toBeVisible({
    timeout: 30_000,
  })
  const drawer = await openTaskCard(operai, 'project-task', taskId)
  // T16 on a narrow window: the owner, the note about what guests see and the mark on the guest's attachment.
  await expect(taskFact(drawer, 'project-task', taskId, 'ticketOwner')).toHaveText(guest.name)
  const note = drawer.getByTestId(`project-task-${taskId}-guests-see`)
  await expect(note).toHaveText('The desk’s guests see this ticket’s title, description and files.')
  await expect(note).toBeInViewport({ ratio: 1 })
  const mark = drawer.getByText('From a guest')
  await mark.scrollIntoViewIfNeeded()
  await expect(mark).toBeInViewport({ ratio: 1 })
  expect(
    await drawer.evaluate((element) => element.scrollWidth - element.clientWidth),
    'the drawer does not scroll sideways',
  ).toBeLessThanOrEqual(0)

  await expect(drawer).not.toContainText('In progress')
  await drawer.getByTestId(`project-task-${taskId}-progress`).click()
  await expect(drawer).toContainText('In progress', { timeout: 15_000 })
  await staff.close()

  await page.reload()
  await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible()
  await expect(page.getByRole('main').getByText('In progress', { exact: true })).toBeVisible()
  await expect(page.getByText('wellD has started on this ticket, so it can no longer be changed.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  expect(page.url()).toBe(url)
  await page.goto(`${PORTAL_URL}/d/${deskId}`)
  await expect(page.getByRole('link', { name: new RegExp(title) })).toContainText('In progress')
  expect(watch.violations).toEqual([])
  await context.close()
})

test('sign out ends the session and Back shows nothing of the guest (AC-3.7)', async ({ browser }) => {
  const { context, page, guest, deskId } = await visit(browser, 'leaver')
  const title = `E2E portal secret ${unique('t')}`
  const ticketId = await createTicketAsGuest(context, deskId, title)
  await page.goto(`${PORTAL_URL}/d/${deskId}`)
  await page.getByRole('link', { name: new RegExp(title) }).click()
  await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible()
  const cookies = await context.cookies(PROJECTS_API_URL)
  expect(cookies).toHaveLength(1)

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByText('You have signed out.')).toBeVisible()

  // The session is over on the server, not only in this browser.
  const replay = await context.request.get(`${PROJECTS_API_URL}/portal/v1/me`, {
    headers: { Cookie: `${cookies[0]!.name}=${cookies[0]!.value}` },
  })
  expect(replay.status()).toBe(401)

  const nothingOfTheGuest = async (where: string) => {
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' }), where).toBeVisible({ timeout: 15_000 })
    const text = await page.evaluate(() => document.body.textContent ?? '')
    for (const secret of [title, guest.email, desk.project.name]) expect(text, where).not.toContain(secret)
  }
  await page.goBack()
  await nothingOfTheGuest('Back inside the portal')
  await page.goBack()
  await nothingOfTheGuest('Back twice')
  // Back from another document: whatever the browser restores.
  await page.goto(`${PROJECTS_API_URL}/portal/v1/title`)
  await page.goBack()
  await nothingOfTheGuest('Back from another document')
  await page.goto(`${PORTAL_URL}/d/${deskId}/t/${ticketId}`)
  await nothingOfTheGuest('the address of the ticket')
  await context.close()
})

test('a guest of two desks moves between them without signing in, and every page holds 320 px (AC-3.8, AC-3.11)', async ({
  browser,
}) => {
  const second = await createDesk(admin, unique('second-with-a-rather-long-project-name'))
  const { context, page, guest, deskId, watch } = await visit(browser, 'two')
  await listGuest(admin, second, guest)
  await setDeskTitle(admin, second, 'Second desk help')
  const secondId = await deskIdOf(context, second)
  const title = `E2E portal narrow ${unique('t')}`
  const ticketId = await createTicketAsGuest(context, deskId, title)
  await page.reload()

  const before = watch.requests.length
  await page.getByTestId('desk-menu-trigger').click()
  await page.getByRole('menuitem', { name: second.project.name }).click()
  await expect(page).toHaveURL(`${PORTAL_URL}/d/${secondId}`)
  await expect(page.getByRole('heading', { level: 1, name: second.project.name })).toBeVisible()
  await expect(page.getByText(title)).toHaveCount(0)
  // AC-10.7: each desk is shown under its own title.
  await expect(frameTitle(page)).toHaveText('Second desk help')
  await expect(page).toHaveTitle(/Second desk help/)
  expect(watch.requests.slice(before).filter((r) => r.url().includes('/sign-in'))).toEqual([])

  await page.setViewportSize({ width: 320, height: 640 })
  for (const [where, path, ready] of [
    ['the list', `/d/${deskId}`, title],
    ['a ticket', `/d/${deskId}/t/${ticketId}`, title],
    ['a new ticket', `/d/${deskId}/new`, 'Send ticket'],
  ] as const) {
    await page.goto(`${PORTAL_URL}${path}`)
    await expect(page.getByText(ready).first(), where).toBeVisible()
    await expect(privacyLink(page), where).toBeVisible()
    await expectNoSidewaysScroll(page, where)
  }
  await page.goto(`${PORTAL_URL}/d/${deskId}/t/${ticketId}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible()
  await expectNoSidewaysScroll(page, 'editing')
  await page.getByTestId('desk-menu-trigger').click()
  await expect(page.getByRole('menuitem', { name: second.project.name })).toBeInViewport({ ratio: 1 })
  await expectNoSidewaysScroll(page, 'the open desk menu')

  const signedOut = await browser.newContext({ viewport: { width: 320, height: 640 } })
  const outside = await signedOut.newPage()
  await outside.goto(`${PORTAL_URL}/sign-in`)
  await expect(outside.getByRole('button', { name: 'Send code' })).toBeVisible()
  await expectNoSidewaysScroll(outside, 'sign-in')
  await outside.getByRole('button', { name: 'I already have a code' }).click()
  await expect(outside.getByLabel('Code')).toBeVisible()
  await expectNoSidewaysScroll(outside, 'the code step')
  await signedOut.close()
  await context.close()
})

test('a guest session opens nothing of Operai and makes no account (AC-3.10)', async ({ browser, baseURL }) => {
  const { context, page, guest, watch } = await visit(browser, 'outsider')
  const auth = (process.env['E2E_AUTH_URL'] ?? process.env['VITE_AUTH_URL'] ?? 'http://localhost:3001').replace(
    /\/$/,
    '',
  )

  expect((await context.request.get(`${PROJECTS_API_URL}/projects`)).status()).toBe(401)
  expect((await context.request.get(`${PROJECTS_API_URL}/projects/${desk.project.id}/desk`)).status()).toBe(401)
  expect((await context.request.get(`${auth}/authz/me`)).status()).toBe(401)
  expect((await context.request.get(`${auth}/auth/token`)).status()).toBe(401)

  // No link into Operai, and nothing asked of the shell while the portal was used.
  const links = await page.locator('a[href]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))
  expect(links.filter((href) => href.startsWith(baseURL!) || href.startsWith(auth))).toEqual([])
  expect(watch.requests.map((r) => r.url()).filter((u) => u.startsWith(baseURL!) || u.startsWith(auth))).toEqual([])

  // A shell route with only the guest's cookie: the sign-in of Operai, never the page.
  const shell = await context.newPage()
  await shell.goto(`${baseURL}/projects/${desk.project.id}`)
  await expect(shell).toHaveURL(new RegExp(`^${auth}/sign-in`), { timeout: 30_000 })
  await expect(shell.getByText(desk.project.name)).toHaveCount(0)

  const users = await fetch(`${auth}/admin/users?q=${encodeURIComponent(guest.email)}`, {
    headers: { Cookie: admin.cookieHeader },
  })
  expect(users.status).toBe(200)
  expect(((await users.json()) as { items: unknown[] }).items).toEqual([])
  await context.close()
})

test('a title set in the Desk card reaches the signed-in guest at a reload, whole at 320 px (AC-10.3, AC-10.7, AC-10.9, AC-10.10)', async ({
  browser,
}) => {
  const own = await createDesk(admin, unique('titled'))
  const { context, page, deskId } = await visit(browser, 'titled', own)
  const fallback = await defaultTitle(context)
  await expect(frameTitle(page)).toHaveText(fallback)

  const staff = await browser.newContext()
  await applySessionCookie(staff, admin)
  const operai = await staff.newPage()
  await operai.goto(`/projects/${own.project.id}`)
  await expect(operai.getByTestId('project-desk-title-value')).toHaveText(fallback, { timeout: 30_000 })
  const setTitle = async (typed: string) => {
    await operai.getByTestId('project-desk-title-change').click()
    const dialog = operai.getByRole('dialog', { name: 'Change title' })
    await dialog.getByLabel('Title').fill(typed)
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  }

  // 60 characters with nowhere to break, between spaces that are not part of it.
  const long = 'W'.repeat(60)
  await setTitle(`  ${long}  `)
  await expect(operai.getByTestId('project-desk-title-value')).toHaveText(long)

  await page.reload()
  await expect(page.getByRole('heading', { level: 2, name: 'Tickets' })).toBeVisible()
  await expect(frameTitle(page)).toHaveText(long)
  await expect(page).toHaveTitle(new RegExp(long))

  await page.setViewportSize({ width: 320, height: 640 })
  const ticketId = await createTicketAsGuest(context, deskId, `E2E portal titled ${unique('t')}`)
  for (const path of [`/d/${deskId}`, `/d/${deskId}/t/${ticketId}`, `/d/${deskId}/new`]) {
    await page.goto(`${PORTAL_URL}${path}`)
    await expect(frameTitle(page)).toHaveText(long)
    await expect(privacyLink(page)).toBeVisible()
    const box = await frameTitle(page).evaluate((element) => ({
      right: element.getBoundingClientRect().right,
      clipped: element.scrollWidth - element.clientWidth,
    }))
    expect(box.right, `${path}: the title ends inside the window`).toBeLessThanOrEqual(320)
    expect(box.clipped, `${path}: nothing of the title is cut`).toBeLessThanOrEqual(0)
    await expectNoSidewaysScroll(page, path)
  }

  // Signed out pages keep the default, whatever a desk is called.
  const anonymous = await browser.newContext()
  const outside = await anonymous.newPage()
  await outside.goto(`${PORTAL_URL}/sign-in`)
  await expect(frameTitle(outside)).toHaveText(fallback)
  await anonymous.close()

  // Only invisible characters: the desk has no title of its own again.
  await setTitle('\u200B \u2060')
  await expect(operai.getByTestId('project-desk-title-value')).toHaveText(fallback)
  await page.reload()
  await expect(frameTitle(page)).toHaveText(fallback)
  await staff.close()
  await context.close()
})

test('a session that ends while editing is signed in again over the form, which keeps the text', async ({
  browser,
}) => {
  const { context, page, guest, deskId, watch } = await visit(browser, 'expired')
  const ticketId = await createTicketAsGuest(context, deskId, `E2E portal expiry ${unique('t')}`)
  await page.goto(`${PORTAL_URL}/d/${deskId}/t/${ticketId}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const changed = `E2E portal changed ${unique('t')}`
  await page.getByLabel('Title').fill(changed)
  await editor(page).click()
  await page.keyboard.type('Kept through the sign-in.')

  await context.clearCookies()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const again = page.getByRole('dialog', { name: 'Your session has ended' })
  await expect(again).toBeVisible()
  await expect(again.getByLabel('Email address')).toHaveValue(guest.email)

  await acceptAnyCode(page, guest)
  await again.getByRole('button', { name: 'I already have a code' }).click()
  await again.getByLabel('Code').fill('00000000')
  await again.getByRole('button', { name: 'Sign in' }).click()
  await expect(again).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByLabel('Title')).toHaveValue(changed)
  await expect(editor(page)).toContainText('Kept through the sign-in.')

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('heading', { level: 2, name: changed })).toBeVisible()
  await expect(page.getByRole('main')).toContainText('Kept through the sign-in.')
  expect(watch.violations).toEqual([])
  await context.close()
})

/**
 * WCAG 2.4.3, design § Accessibility (S6, S7, S8). Only a browser drops the focus of an `inert` subtree, so only here
 * can a send be seen to lose it: with Enter in the title, or a click on the button while the title has the focus.
 */
for (const form of ['a new ticket', 'an edit'] as const) {
  test(`sending ${form} never loses the focus`, async ({ browser }) => {
    const editing = form === 'an edit'
    const { context, page, guest, deskId, watch } = await visit(browser, editing ? 'focus-edit' : 'focus-new')
    const desks = `${PROJECTS_API_URL}/portal/v1/desks/${deskId}`
    let ticketId = ''
    if (editing) {
      ticketId = await createTicketAsGuest(context, deskId, `E2E portal focus ${unique('t')}`)
      await page.goto(`${PORTAL_URL}/d/${deskId}/t/${ticketId}`)
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
    } else {
      await page.getByRole('link', { name: 'New ticket' }).click()
    }
    const prefix = editing ? 'edit-ticket' : 'new-ticket'
    const title = page.getByLabel('Title')
    const submit = page.locator('main form button[type="submit"]')
    const hold = () =>
      editing
        ? holdRequest(page, 'PATCH', `${desks}/tickets/${ticketId}`)
        : holdRequest(page, 'POST', `${desks}/tickets`)
    const typed = `E2E portal focused ${unique('t')}`
    await title.fill(typed)

    const ways = {
      'Enter in the title': async () => title.press('Enter'),
      'a click from the title': async () => {
        await title.focus()
        await submit.click()
      },
      'a click from the editor': async () => {
        await editor(page).click()
        await submit.click()
      },
      'Enter on the button': async () => submit.press('Enter'),
      'Space on the button': async () => submit.press('Space'),
    }
    for (const [way, send] of Object.entries(ways)) {
      const request = await hold()
      await send()
      await request.held
      await expect(submit, `${way}: while the send runs`).toHaveAttribute('aria-busy', 'true')
      await expect(title.locator('xpath=ancestor::*[@inert]'), `${way}: the fields are inert`).toHaveCount(1)
      await expect(submit, `${way}: while the send runs`).toBeFocused()
      request.refuse(503, 'desk_unconfigured')
      await expect(submit, `${way}: after the refusal`).not.toHaveAttribute('aria-busy', 'true')
      await expect(submit, `${way}: after the refusal`).toBeFocused()
    }

    // The server refuses a field, which was inert a moment before.
    const fields = {
      title,
      description: editor(page),
      files: page.getByTestId(`${prefix}-files-add`),
    }
    for (const [field, target] of Object.entries(fields)) {
      const request = await hold()
      await title.press('Enter')
      await request.held
      request.refuse(400, 'validation_failed', field)
      await expect(target, `the server refuses ${field}`).toBeFocused()
    }

    // Refused by the page itself: nothing is sent, the field takes the focus.
    await title.fill('')
    await submit.click()
    await expect(title).toBeFocused()
    await title.fill(typed)

    // A guest who moves on while the send runs is not pulled back.
    const moved = await hold()
    await title.press('Enter')
    await moved.held
    await page.keyboard.press('Tab')
    const cancel = page.getByRole('button', { name: 'Cancel' })
    await expect(cancel).toBeFocused()
    moved.refuse(503, 'desk_unconfigured')
    await expect(submit).not.toHaveAttribute('aria-busy', 'true')
    await expect(cancel).toBeFocused()

    if (editing) {
      // A colleague changes the title meanwhile: each answer to the question gives the focus back.
      const theirs = await context.request.patch(`${desks}/tickets/${ticketId}`, {
        headers: { Origin: PORTAL_URL },
        data: { title: `E2E portal theirs ${unique('t')}` },
      })
      expect(theirs.status()).toBe(200)
      const ask = page.getByRole('alertdialog', { name: /changed/i })
      const answers = {
        'Keep editing': async () => ask.getByRole('button', { name: 'Keep editing' }).press('Enter'),
        Escape: async () => page.keyboard.press('Escape'),
        'the close button': async () => ask.getByRole('button', { name: 'Close' }).click(),
      }
      for (const [answer, give] of Object.entries(answers)) {
        await title.press('Enter')
        await expect(ask, answer).toBeVisible()
        await give()
        await expect(ask, answer).toHaveCount(0)
        await expect(submit, `changed meanwhile, ${answer}`).toBeFocused()
      }
      const anyway = await hold()
      await title.press('Enter')
      await ask.getByRole('button', { name: 'Save anyway' }).click()
      await anyway.held
      await expect(submit, 'changed meanwhile, Save anyway').toBeFocused()
      anyway.refuse(503, 'desk_unconfigured')
      await expect(submit).not.toHaveAttribute('aria-busy', 'true')
      await expect(submit).toBeFocused()
    }

    // The session ends: S8 gives the focus back to the button, however it is left.
    const again = page.getByRole('dialog', { name: 'Your session has ended' })
    await context.clearCookies()
    await title.press('Enter')
    await expect(again).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(again).toHaveCount(0)
    await expect(submit, 'S8 closed with Escape, sent with Enter').toBeFocused()

    // Opened again from the warning, whose button is gone while the dialog is up.
    const reopen = page.getByRole('button', { name: 'Sign in', exact: true })
    await reopen.click()
    await expect(again).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(again).toHaveCount(0)
    await expect(submit, 'S8 opened again and closed with Escape').toBeFocused()

    await acceptAnyCode(page, guest)
    const signInAgain = async () => {
      await again.getByRole('button', { name: 'I already have a code' }).click()
      await again.getByLabel('Code').fill('00000000')
      await again.getByRole('button', { name: 'Sign in' }).click()
      await expect(again).toHaveCount(0, { timeout: 15_000 })
    }
    await reopen.click()
    await signInAgain()
    await expect(submit, 'signed in again, from the warning').toBeFocused()

    await context.clearCookies()
    await title.focus()
    await submit.click()
    await signInAgain()
    await expect(submit, 'signed in again, sent with a click').toBeFocused()

    await context.clearCookies()
    await title.press('Enter')
    await signInAgain()
    await expect(submit, 'signed in again, sent with Enter').toBeFocused()

    // It goes through: the next screen's heading takes the focus.
    await title.press('Enter')
    // The colleague's title is still the one held: the edit asks once more.
    if (editing) await page.getByRole('button', { name: 'Save anyway' }).click()
    const next = page.getByRole('heading', { level: 2 }).first()
    await expect(submit).toHaveCount(0, { timeout: 20_000 })
    await expect(next).toHaveText(typed)
    await expect(next).toBeFocused()
    expect(watch.violations).toEqual([])
    await context.close()
  })
}

test('Edit while files are outstanding asks first, and the form opens on the ticket as it is', async ({ browser }) => {
  const { context, page } = await visit(browser, 'outstanding')
  let refused = 0
  await context.route(/^https?:\/\/[^/]+:\d+\/[^/]*activities[^/]*\/?$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    refused += 1
    return route.abort()
  })
  await page.getByRole('link', { name: 'New ticket' }).click()
  await page.getByLabel('Title').fill(`E2E portal outstanding ${unique('t')}`)
  await attach(page, 'new-ticket', 'lost.txt')
  await page.getByRole('button', { name: 'Send ticket' }).click()
  await expect(page.getByText(/these files were not uploaded: lost\.txt/)).toBeVisible({ timeout: 30_000 })
  expect(refused, 'the upload to the bucket was the request that was stopped').toBeGreaterThan(0)

  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const ask = page.getByRole('alertdialog', { name: 'Some files have not been uploaded' })
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Stay here' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByText(/these files were not uploaded: lost\.txt/)).toBeVisible()

  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const reread = page.waitForResponse(
    (r) => /\/portal\/v1\/desks\/[^/]+\/tickets\/[^/]+$/.test(r.url()) && r.request().method() === 'GET',
  )
  await ask.getByRole('button', { name: 'Edit anyway' }).click()
  expect((await reread).status()).toBe(200)
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible()
  await expect(page.getByText(/were not uploaded/)).toHaveCount(0)
  await context.close()
})

test('signing in from the link of the second desk lands on that desk, ten times out of ten', async ({ browser }) => {
  test.setTimeout(240_000)
  const second = await createDesk(admin, unique('zz-link-second'))
  const landed: string[] = []
  // One guest for all ten: an Operai user may add only so many guests in ten minutes.
  const guest = await addGuest(admin, desk, unique('link'))
  await listGuest(admin, second, guest)
  for (let round = 0; round < 10; round++) {
    const context = await browser.newContext()
    await signInGuest(context, guest)
    const secondId = await deskIdOf(context, second)
    // The linked desk must not be the one the portal would open by itself, or the check proves nothing.
    expect((await portalDesks(context))[0]!.id).not.toBe(secondId)
    await context.clearCookies()

    const page = await context.newPage()
    await acceptAnyCode(page, guest)
    await page.goto(`${PORTAL_URL}/d/${secondId}`)
    await expect(page).toHaveURL(new RegExp('/sign-in\\?next='))
    await page.getByLabel('Email address').fill(guest.email)
    await page.getByRole('button', { name: 'I already have a code' }).click()
    await page.getByLabel('Code').fill('00000000')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Tickets' })).toBeVisible()
    // Settled: the first desk would take over a moment after.
    await page.waitForTimeout(500)
    const heading = await page.getByRole('heading', { level: 1 }).textContent()
    landed.push(page.url() === `${PORTAL_URL}/d/${secondId}` && heading === second.project.name ? 'second' : page.url())
    await context.close()
  }
  expect(landed).toEqual(Array.from({ length: 10 }, () => 'second'))
})

test('a portal write without a JSON content type is refused and changes nothing', async ({ browser }) => {
  const { context, deskId } = await visit(browser, 'csrf')
  const refused = await context.request.post(`${PROJECTS_API_URL}/portal/v1/desks/${deskId}/tickets`, {
    headers: { Origin: 'http://elsewhere.invalid', 'Content-Type': 'text/plain' },
    data: JSON.stringify({ ticketId: crypto.randomUUID(), title: 'E2E portal forged' }),
  })
  expect(refused.status()).toBe(415)
  const list = await apiCall<{ items: { subject?: string }[] }>(
    (
      process.env['E2E_ACTIVITIES_API_URL'] ??
      process.env['VITE_ACTIVITIES_API_URL'] ??
      'http://localhost:8087'
    ).replace(/\/$/, ''),
    admin,
    'GET',
    `/tasks?projectId=${desk.project.id}&status=open&pageSize=100`,
  )
  expect(JSON.stringify(list.body)).not.toContain('E2E portal forged')
  await context.close()
})

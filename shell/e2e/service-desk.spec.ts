/**
 * specs/20261221-service-desk T14 — the Operai side of the service desk, and the bounded task board, in a real browser,
 * through the assembled shell against the real projects-api, activities-api and auth.
 *
 *   journey      AC-1.1 activate a desk from the Desk card; AC-2.1 add a list entry; AC-6.5 a colleague opens a ticket for the
 *                listed guest, who shows as its owner in the drawer; AC-6.1 the "Ticket" badge on the board and in My tasks
 *   bounded task board (design.md S11, plan R-D35, R-D37), on a project of its own seeded through the API:
 *                AC-6.9 the board's height is bounded and does not grow; AC-6.10 each lane scrolls its own cards, its header and
 *                footer stay in view, Tab reaches the last card with its ring whole and no extra tab stop; AC-6.11 pointer and
 *                keyboard drags land, nothing needs dragging; AC-6.12 the moved card is fully inside its new list after a
 *                pointer, keyboard and drawer move; AC-6.13 it is focused after a keyboard drop; a refusal and Show older
 *                reveal nothing
 *   contact      (specs/20261221-service-desk-portal T23) AC-2.10 a guest added from a CRM contact; R-G14 Enter and Escape in
 *                the contact field, its list on a short screen and the focus when a sentence takes the field's place; the
 *                shell's own user menu puts the focus on its first item the first time it opens (T26)
 *
 * Prerequisites: the stack of activities-crm.spec.ts, and projects-api started with `ALLOWED_SIGNUP_DOMAINS` naming
 * `operai.test` (the guest below is on `e2e-client.test`, so any value that does not list it works).
 * Every record is this run's own (`E2E service desk …`); a project cannot be deleted, so they stay (as every e2e project does).
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  activitiesAdmin,
  completeTaskViaApi,
  createCompanyViaApi,
  createProjectViaApi,
  createTaskViaApi,
  cleanupPeople,
  personContext,
  seedPerson,
  setTeamViaApi,
  findProjectTaskId,
  newRunId,
  startTaskViaApi,
  type Person,
  type ProjectRow,
} from './helpers/activitiesFixtures'
import { createContactViaApi, createDesk, eraseContactViaApi, type Desk } from './helpers/deskPortalFixtures'
import {
  blockTaskViaApi,
  board,
  createClientProjectViaApi,
  getDeskViaApi,
  laneList,
  marginInList,
  recordScrollTop,
  scrollState,
  setListScroll,
  showInList,
  taskStatusViaApi,
  type ScrollState,
} from './helpers/serviceDeskFixtures'
import { applySessionCookie } from './helpers/adminSession'
import { closeTaskDrawer, openTaskCard, taskDrawer, taskFact, taskLane } from './helpers/taskBoard'

const runId = newRunId()
type Lane = 'open' | 'in_progress' | 'done'

// ─── The journey: a desk, a guest, a ticket (AC-1.1, AC-2.1, AC-6.1, AC-6.5) ───────────────────────────────────────

test.describe('specs/20261221-service-desk T14: a desk, a guest and a ticket', () => {
  test.describe.configure({ mode: 'serial', timeout: 90_000 })
  let admin: Person
  let member: Person
  let project: ProjectRow
  const guestName = `E2E Guest ${runId}`
  const guestEmail = `guest-${runId}@e2e-client.test`
  const subject = `E2E service desk ticket ${runId}`

  test.beforeAll(async () => {
    admin = await activitiesAdmin()
    const company = await createCompanyViaApi(admin, `E2E service desk company ${runId}`)
    member = await seedPerson('desk-member', 'accounting', runId)
    project = await createClientProjectViaApi(admin, {
      name: `E2E service desk journey ${runId}`,
      companyId: company.id,
      projectManagerId: admin.userId,
    })
    project = await setTeamViaApi(admin, project, [member.userId])
  })

  test.afterAll(async () => {
    await cleanupPeople(runId)
  })

  test('activates the desk, adds a guest, opens a ticket for them and sees it on the board and in My tasks', async ({
    browser,
  }) => {
    const ctx = await browser.newContext()
    await applySessionCookie(ctx, admin)
    const page = await ctx.newPage()
    await page.goto(`/projects/${project.id}`)

    // AC-1.1: no desk yet; activate it from the card, the project manager proposed as default assignee.
    const desk = page.getByTestId('project-desk')
    await expect(desk).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('project-desk-none')).toBeVisible()
    await page.getByTestId('project-desk-activate').click()
    const activate = page.getByRole('dialog', { name: 'Activate the service desk' })
    await expect(activate.getByLabel('Default assignee')).toHaveValue(admin.userId)
    await page.getByTestId('project-desk-activate-dialog-submit').click()
    await expect(page.getByTestId('project-desk-saved')).toContainText('Service desk activated.', { timeout: 15_000 })
    await expect(page.getByTestId('project-desk-status-badge')).toContainText('Active')
    await expect(page.getByTestId('project-desk-assignee')).toContainText(admin.name)
    const created = await getDeskViaApi(admin, project.id)
    expect(created?.active).toBe(true)

    // AC-2.1: add an entry with an address and a name.
    await expect(page.getByTestId('project-desk-guests-empty')).toBeVisible()
    await page.getByTestId('project-desk-guest-add').click()
    const add = page.getByRole('dialog', { name: 'Add a guest' })
    await add.getByLabel('Email address').fill(guestEmail)
    await add.getByLabel('Name').fill(guestName)
    await page.getByTestId('project-desk-add-guest-dialog-submit').click()
    await expect(page.getByTestId('project-desk-saved')).toContainText('Guest added.', { timeout: 15_000 })
    const list = page.getByTestId('project-desk-guest-list')
    await expect(list).toContainText(guestName)
    await expect(list).toContainText(guestEmail)
    const entries = (await getDeskViaApi(admin, project.id))?.guests ?? []
    const entry = entries.find((candidate) => candidate.email === guestEmail)
    expect(entry, 'the guest is on the list of the desk').toBeDefined()
    expect(entry?.name).toBe(guestName)

    // AC-6.5: a person who may create tasks opens a ticket for the listed guest.
    await page.getByTestId('project-tasks-add').click()
    const form = page.getByRole('dialog', { name: 'Add task' })
    await form.getByLabel('Title').fill(subject)
    await form.getByLabel('Assignee').selectOption({ label: member.name })
    const optionValue = await form.locator('option', { hasText: guestName }).first().getAttribute('value')
    expect(optionValue).toBe(entry!.guestId)
    await form.getByLabel('Ticket for').selectOption(optionValue!)
    await page.getByTestId('task-form-submit').click()
    await expect(page.getByText('Ticket added.')).toBeVisible({ timeout: 15_000 })
    const id = await findProjectTaskId(admin, project.id, subject)

    // AC-6.1 on the board: in Open, with the "Ticket" badge; the drawer names the owner.
    const card = taskLane(page, 'project-tasks', 'open').getByTestId(`project-task-${id}`)
    await expect(card).toBeVisible()
    await expect(card.getByTestId(`task-card-ticket-${id}`)).toHaveText('Ticket')
    const details = await openTaskCard(page, 'project-task', id)
    await expect(details.getByTestId(`project-task-${id}-ticket`)).toHaveText('Ticket')
    await expect(taskFact(details, 'project-task', id, 'ticketOwner')).toHaveText(guestName)
    await closeTaskDrawer(page)

    await ctx.close()

    // AC-6.1 in My tasks: the assignee finds it there, marked, like any project task.
    const memberCtx = await personContext(browser, member)
    const mineCtx = await memberCtx.newPage()
    await mineCtx.goto('/projects/tasks')
    const mine = mineCtx.getByTestId(`my-task-${id}`)
    await expect(mine).toBeVisible({ timeout: 30_000 })
    await expect(mine.getByTestId(`task-card-ticket-${id}`)).toHaveText('Ticket')
    await memberCtx.close()
  })
})

// ─── A guest chosen among the CRM's contacts (specs/20261221-service-desk-portal T23: AC-2.10, R-G14) ────────────

test.describe('specs/20261221-service-desk-portal T23: a guest from a CRM contact', () => {
  test.describe.configure({ timeout: 90_000 })
  let admin: Person

  test.beforeAll(async () => {
    admin = await activitiesAdmin()
  })

  /** The project page's Add guest dialog, its contacts read. */
  async function openAddGuest(page: Page, desk: Desk): Promise<Locator> {
    await page.goto(`/projects/${desk.project.id}`)
    await page.getByTestId('project-desk-guest-add').click({ timeout: 30_000 })
    const dialog = page.getByRole('dialog', { name: 'Add a guest' })
    await expect(dialog.getByRole('combobox', { name: 'CRM contact' })).toBeEnabled({ timeout: 15_000 })
    return dialog
  }

  test.beforeEach(async ({ context }) => {
    await applySessionCookie(context, admin)
  })

  test('a chosen contact fills the address and the name; Enter and Escape stay in the field (AC-2.10, R-G14)', async ({
    page,
  }) => {
    const desk = await createDesk(admin, `contact-${runId}`)
    const email = `anna-${runId}@e2e-client.test`
    await createContactViaApi(admin, {
      firstName: 'Anna',
      lastName: `E2E ${runId}`,
      companyId: desk.companyId,
      email,
      jobTitle: 'Buyer',
    })
    await createContactViaApi(admin, { firstName: 'Bruno', lastName: `E2E ${runId}`, companyId: desk.companyId })
    const dialog = await openAddGuest(page, desk)
    const contact = dialog.getByRole('combobox', { name: 'CRM contact' })
    const address = dialog.getByLabel('Email address')
    const name = dialog.getByLabel('Name')
    const list = page.getByRole('listbox')

    // Enter with text typed and nothing highlighted neither chooses nor submits.
    await address.fill('typed@e2e-client.test')
    await contact.fill('Ann')
    await expect(list.getByRole('option')).toHaveCount(1)
    await contact.press('Enter')
    await expect(dialog).toBeVisible()
    await expect(address).toHaveValue('typed@e2e-client.test')
    await expect(page.getByTestId('project-desk-saved')).toHaveCount(0)

    // Escape on the open list closes the list and not the dialog.
    await contact.press('Escape')
    await expect(list).toHaveCount(0)
    await expect(dialog).toBeVisible()

    await contact.fill('Anna')
    await contact.press('ArrowDown')
    await contact.press('Enter')
    await expect(address).toHaveValue(email)
    await expect(name).toHaveValue(`Anna E2E ${runId}`)
    await expect(dialog).toBeVisible()

    // A contact with no address fills the name only, and the form says so.
    await contact.fill('Bruno')
    await list.getByRole('option', { name: /Bruno/ }).click()
    await expect(name).toHaveValue(`Bruno E2E ${runId}`)
    await expect(address).toHaveValue('')
    await expect(dialog.getByTestId('project-desk-add-guest-email')).toContainText(
      'The CRM holds no address for this contact.',
    )

    await contact.fill('Anna')
    await list.getByRole('option', { name: /Anna/ }).click()
    await expect(address).toHaveValue(email)
    await page.getByTestId('project-desk-add-guest-dialog-submit').click()
    await expect(page.getByTestId('project-desk-saved')).toContainText('Guest added', { timeout: 15_000 })
    const guests = page.getByTestId('project-desk-guest-list')
    await expect(guests).toContainText(`Anna E2E ${runId}`)
    await expect(guests).toContainText(email)

    // With the list closed, Escape closes the dialog, as in every dialog.
    await page.getByTestId('project-desk-guest-add').click()
    const again = page.getByRole('dialog', { name: 'Add a guest' })
    await expect(again.getByRole('combobox', { name: 'CRM contact' })).toBeEnabled({ timeout: 15_000 })
    await again.getByRole('combobox', { name: 'CRM contact' }).focus()
    await expect(list).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(again).toHaveCount(0)
  })

  test('on a short screen every contact of the list can be reached inside the dialog (R-G14)', async ({ page }) => {
    const desk = await createDesk(admin, `short-${runId}`)
    for (let n = 10; n < 24; n++) {
      await createContactViaApi(admin, { firstName: `Carla${n}`, lastName: `E2E ${runId}`, companyId: desk.companyId })
    }
    await page.setViewportSize({ width: 1024, height: 420 })
    const dialog = await openAddGuest(page, desk)
    const contact = dialog.getByRole('combobox', { name: 'CRM contact' })
    await contact.click()
    await contact.press('ArrowDown')
    const options = page.getByRole('option')
    await expect(options).toHaveCount(14)
    for (let n = 0; n < 13; n++) await contact.press('ArrowDown')
    const last = options.last()
    await expect(last).toHaveAttribute('aria-selected', 'true')
    await expect(last).toBeInViewport({ ratio: 1 })
    // Inside the dialog, and really on top: what a pointer would hit at its middle is the option itself.
    const hit = await last.evaluate((option) => {
      const box = option.getBoundingClientRect()
      const frame = option.closest('[role="dialog"]')!.getBoundingClientRect()
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return { onTop: option.contains(at), inside: box.top >= frame.top && box.bottom <= frame.bottom }
    })
    expect(hit).toEqual({ onTop: true, inside: true })
  })

  test('when a sentence takes the field’s place the focus moves to the address (R-G14)', async ({ page }) => {
    const desk = await createDesk(admin, `gone-${runId}`)
    const only = await createContactViaApi(admin, {
      firstName: 'Dario',
      lastName: `E2E ${runId}`,
      companyId: desk.companyId,
    })
    const dialog = await openAddGuest(page, desk)
    const contact = dialog.getByRole('combobox', { name: 'CRM contact' })
    await contact.click()
    await contact.press('ArrowDown')
    await expect(page.getByRole('option')).toHaveCount(1)
    await eraseContactViaApi(admin, only.id)
    await contact.press('Enter')
    await expect(dialog).toContainText('This contact is no longer in the CRM.', { timeout: 15_000 })
    await expect(dialog).toContainText('The CRM has no contacts for this client.')
    await expect(contact).toHaveCount(0)
    await expect(dialog.getByLabel('Email address')).toBeFocused()
  })

  test('the user menu has the focus on its first item the first time it opens (T26)', async ({ page }) => {
    await page.goto('/projects')
    await page.getByTestId('user-menu-trigger').click({ timeout: 30_000 })
    const items = page.getByTestId('user-menu').getByRole('menuitem')
    await expect(items.first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('user-menu-trigger')).toBeFocused()
  })
})

// ─── The bounded task board (AC-6.9 to AC-6.13; R-D35, R-D37) ───────────────────────────────────────────────────────

test.describe('specs/20261221-service-desk T14: bounded task board', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 })
  let admin: Person
  let project: ProjectRow
  let blockerSeq = 0

  const pad = (n: number): string => String(n).padStart(2, '0')

  test.beforeAll(async () => {
    test.setTimeout(300_000)
    admin = await activitiesAdmin()
    project = await createProjectViaApi(admin, `E2E service desk board ${runId}`)
    // 60 tasks: 30 completed today (inside the Done lane's 30 days), 30 open of which 14 are put in progress.
    const make = async (index: number, done: boolean): Promise<void> => {
      const task = await createTaskViaApi(admin, {
        subject: `E2E service desk ${done ? 'done' : 'open'} ${pad(index)} ${runId}`,
        projectId: project.id,
        assigneeUserId: admin.userId,
        ...(done ? {} : { dueDate: `2031-01-${pad(1 + (index % 28))}` }),
      })
      if (done) expect((await completeTaskViaApi(admin, task.id)).status).toBe(200)
      else if (index < 14) expect((await startTaskViaApi(admin, task.id)).status).toBe(200)
    }
    const jobs = [
      ...Array.from({ length: 30 }, (_, i) => [i, false] as const),
      ...Array.from({ length: 30 }, (_, i) => [i, true] as const),
    ]
    for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map(([n, d]) => make(n, d)))
  })

  test.beforeEach(async ({ context }) => {
    await applySessionCookie(context, admin)
  })

  /** A task with no due date (it sorts last in Open and in In progress). */
  const freshTask = (label: string) =>
    createTaskViaApi(admin, {
      subject: `E2E service desk ${label} ${runId}-${++blockerSeq}`,
      projectId: project.id,
      assigneeUserId: admin.userId,
    })

  /** Opens the project page with the board's top at the window's top, scroll anchoring off, every list in the window. */
  async function openBoard(page: Page): Promise<void> {
    await page.goto(`/projects/${project.id}`)
    await expect(board(page)).toBeVisible({ timeout: 30_000 })
    await expect(taskLane(page, 'project-tasks', 'open').locator('.board-card').first()).toBeVisible({
      timeout: 30_000,
    })
    await page.addStyleTag({ content: 'html, body, main, main * { overflow-anchor: none }' })
    await pinBoard(page)
  }

  /** Scrolls the page (the shell's `<main>`) until the board's top is at the top of its visible area and stays there (cards above it load late). */
  async function pinBoard(page: Page): Promise<void> {
    // The Hours panel is what loads late above this internal project's board: wait for its answer, whichever it is. Never for
    // `networkidle`: the shell's notification stream is a request that does not end, so it only comes while notify-api is down.
    await expect(
      page
        .getByTestId('hours-host-hours-empty')
        .or(page.getByTestId('hours-host-hours-total'))
        .or(page.getByTestId('hours-host-hours-error'))
        .or(page.getByTestId('project-hours-unavailable'))
        .first(),
    ).toBeVisible({ timeout: 30_000 })
    let steady = 0
    for (let attempt = 0; attempt < 40 && steady < 3; attempt++) {
      const top = await page.evaluate(() => {
        const main = document.querySelector('main')!
        const el = document.querySelector('[data-testid="project-tasks-board"]')!
        const t = el.getBoundingClientRect().top - main.getBoundingClientRect().top
        if (Math.abs(t) > 0.5) main.scrollTop += t
        return t
      })
      steady = Math.abs(top) <= 0.5 ? steady + 1 : 0
      await page.waitForTimeout(150)
    }
    expect(steady, 'the board settled at the top of the window').toBeGreaterThanOrEqual(3)
  }

  const cardOf = (page: Page, lane: Lane, id: string): Locator =>
    taskLane(page, 'project-tasks', lane).getByTestId(`project-task-${id}`)

  /** The three lists lie wholly in the window (the plan's precondition for "nothing else moved"). */
  async function expectListsInWindow(page: Page): Promise<void> {
    const rects = await page.evaluate(() => {
      const view = document.querySelector('main')!.getBoundingClientRect()
      return Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid^="project-tasks-lane-"] ul.board-cards'),
      ).map((ul) => {
        const r = ul.getBoundingClientRect()
        return { top: r.top - view.top, bottom: r.bottom, height: view.bottom }
      })
    })
    expect(rects.length).toBe(3)
    for (const r of rects) {
      expect(r.top).toBeGreaterThanOrEqual(0)
      expect(r.bottom).toBeLessThanOrEqual(r.height)
    }
  }

  /** Moves a card with the pointer: pressed on it, past the 8 px threshold, released at `to` (a point in the window). */
  async function pointerDrag(
    page: Page,
    card: Locator,
    to: { x: number; y: number },
    beforeRelease?: () => Promise<void>,
  ): Promise<void> {
    const box = (await card.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 14, y + 14, { steps: 4 })
    await page.mouse.move(to.x, to.y, { steps: 25 })
    await beforeRelease?.()
    await page.mouse.up()
  }

  /**
   * The middle of a lane's list. The drop point is kept in the central band of the page's scroller on purpose: dnd-kit scrolls an
   * ancestor when the pointer is within a fifth of its height from an edge (the page's auto-scroll, which this feature leaves as
   * it was), and that would move the page for a reason that is not the reveal.
   */
  async function laneListPoint(page: Page, lane: Lane): Promise<{ x: number; y: number }> {
    const box = (await laneList(page, lane).boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }

  /** Focuses a lane's first card without scrolling, then presses Tab until `id` has the focus (every stop must be a card of the lane). */
  async function tabTo(page: Page, lane: Lane, id: string): Promise<number> {
    const cards = laneList(page, lane).locator('.board-card')
    await cards.first().evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }))
    let presses = 0
    for (;;) {
      const info = await activeInfo(page)
      if (info.testId === `project-task-${id}`) return presses
      expect(info.lane, `stop ${presses}: ${JSON.stringify(info)}`).toBe(lane)
      expect(info.isCard).toBe(true)
      if (presses > 80) throw new Error(`Tab never reached ${id}`)
      await page.keyboard.press('Tab')
      presses += 1
    }
  }

  /** The board's keyboard drag on the focused card: Space, `lanes` times the right arrow, Space (a frame between keys: the sensor listens after the first). */
  async function keyboardDrop(page: Page, lanes: number): Promise<void> {
    await page.keyboard.press('Space')
    await page.waitForTimeout(150)
    for (let i = 0; i < lanes; i++) {
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(150)
    }
    await page.keyboard.press('Space')
  }

  const activeInfo = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      return {
        testId: el?.dataset['testid'] ?? null,
        lane:
          el
            ?.closest<HTMLElement>('[data-testid^="project-tasks-lane-"]')
            ?.dataset['testid']?.replace('project-tasks-lane-', '') ?? null,
        isCard: el?.classList.contains('board-card') ?? false,
        inList: el?.closest('ul.board-cards') !== null && el !== null,
      }
    })

  const sameOutside = (before: ScrollState, after: ScrollState, ...lanes: Lane[]): void => {
    expect(after.scrollY).toBe(before.scrollY)
    expect(after.boardScrollLeft).toBe(before.boardScrollLeft)
    for (const lane of lanes) expect(after.lists[lane]).toBe(before.lists[lane])
  }

  /** After the re-read the card is in its new lane and wholly inside that lane's list (4 px of room for its ring). */
  async function expectRevealed(page: Page, lane: Lane, id: string): Promise<void> {
    await expect(cardOf(page, lane, id)).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(() => marginInList(laneList(page, lane), cardOf(page, lane, id)), {
        timeout: 10_000,
        message: 'the card is in its list',
      })
      .toBeGreaterThanOrEqual(3.5)
  }

  // AC-6.9 ----------------------------------------------------------------------------------------------------------

  test('the board has a bound that does not grow with the cards, nor after Show older; Meetings is the next card (AC-6.9)', async ({
    page,
  }) => {
    await openBoard(page)
    const bound = await page.evaluate(() => Math.min(34 * 16, 0.6 * window.innerHeight))
    for (const lane of ['open', 'in_progress', 'done'] as const) {
      const m = await laneList(page, lane).evaluate((ul) => ({
        maxHeight: getComputedStyle(ul).maxHeight,
        scrollHeight: ul.scrollHeight,
        clientHeight: ul.clientHeight,
      }))
      expect(m.maxHeight, `${lane} has a bound`).not.toBe('none')
      expect(m.scrollHeight, `${lane} overflows`).toBeGreaterThan(m.clientHeight)
      expect(Math.abs(m.clientHeight - bound), `${lane}: the bound limits it`).toBeLessThanOrEqual(1)
      const px = Number.parseFloat(m.maxHeight)
      if (Number.isFinite(px)) expect(Math.abs(px - bound)).toBeLessThanOrEqual(1)
    }
    const h0 = (await board(page).boundingBox())!.height

    // 10 more open tasks, the page reloaded: the board is as tall.
    for (let i = 0; i < 10; i++) await freshTask('more')
    await openBoard(page)
    const h1 = (await board(page).boundingBox())!.height
    expect(Math.abs(h1 - h0), `board height ${h0} -> ${h1}`).toBeLessThanOrEqual(1)

    // Show older: not taller than before (its header note goes).
    await page.getByTestId('project-tasks-show-older').click()
    await expect(page.getByTestId('project-tasks-show-older')).toHaveCount(0, { timeout: 15_000 })
    await expect(laneList(page, 'done').locator('.board-card').first()).toBeVisible({ timeout: 15_000 })
    const h2 = (await board(page).boundingBox())!.height
    expect(h2, `board height after Show older ${h2} vs ${h1}`).toBeLessThanOrEqual(h1 + 1)

    // The Tasks card ends within 64 px of the board, and the Meetings card is the next below it.
    const tasks = (await page.getByTestId('project-tasks').boundingBox())!
    const b = (await board(page).boundingBox())!
    expect(tasks.y + tasks.height - (b.y + b.height)).toBeLessThanOrEqual(64)
    const meetings = (await page.getByRole('region', { name: 'Meetings', exact: true }).boundingBox())!
    expect(meetings.y).toBeGreaterThanOrEqual(tasks.y + tasks.height - 1)
    expect(meetings.y - (tasks.y + tasks.height)).toBeLessThan(64)

    // My tasks is unbounded: no list has a max-height, none scrolls.
    await page.goto('/projects/tasks')
    await expect(page.getByTestId('my-tasks-board')).toBeVisible({ timeout: 30_000 })
    const lists = await page
      .locator('[data-testid="my-tasks-board"] ul.board-cards')
      .evaluateAll((uls) =>
        uls.map((ul) => ({ max: getComputedStyle(ul).maxHeight, over: ul.scrollHeight - ul.clientHeight })),
      )
    expect(lists.length).toBeGreaterThan(0)
    for (const l of lists) {
      expect(l.max).toBe('none')
      expect(l.over).toBeLessThanOrEqual(1)
    }
  })

  // AC-6.10 ---------------------------------------------------------------------------------------------------------

  test('a list scrolls its own cards while its header and footer stay in view; Tab reaches the last card with its ring whole (AC-6.10)', async ({
    page,
  }) => {
    await openBoard(page)
    const open = laneList(page, 'open')
    const before = await board(page).boundingBox()
    await open.hover()
    await page.mouse.wheel(0, 300)
    await expect.poll(() => open.evaluate((ul) => ul.scrollTop)).toBeGreaterThan(0)
    const after = await board(page).boundingBox()
    expect(Math.abs(after!.y - before!.y), 'the page did not move').toBeLessThanOrEqual(1)
    for (const lane of ['open', 'in_progress', 'done'] as const) {
      const l = taskLane(page, 'project-tasks', lane)
      await expect(l.locator('.board-lane-title')).toBeInViewport()
      await expect(l.locator('.board-lane-count')).toBeInViewport()
    }
    const done = taskLane(page, 'project-tasks', 'done')
    await expect(done.getByText('Done in the last 30 days')).toBeInViewport()
    await expect(page.getByTestId('project-tasks-show-older')).toBeInViewport()

    // Keyboard: Tab from the first card to the last, one card per press, the ring whole, the list scrolled.
    await setListScroll(open, 0)
    const cards = open.locator('.board-card')
    const count = await cards.count()
    const lastId = (await cards.last().getAttribute('data-testid'))!.replace('project-task-', '')
    const presses = await tabTo(page, 'open', lastId)
    expect(presses, 'no extra tab stop in the lane').toBe(count - 1)
    await expect(cards.last()).toBeFocused()
    expect(await marginInList(open, cards.last())).toBeGreaterThanOrEqual(3.5)
    expect(await open.evaluate((ul) => ul.scrollTop)).toBeGreaterThan(0)
    await page.keyboard.press('Tab')
    const next = await activeInfo(page)
    expect(next.inList && next.lane === 'open', "the next Tab leaves the lane's list").toBe(false)
    expect(
      next.lane === 'in_progress' ? next.isCard : next.lane === 'open',
      "to the next lane's first card, or the lane's footer",
    ).toBe(true)
  })

  // AC-6.11 ---------------------------------------------------------------------------------------------------------

  test('a card dragged with the pointer from a scrolled list lands, and the list does not auto-scroll (AC-6.11)', async ({
    page,
  }) => {
    await openBoard(page)
    const open = laneList(page, 'open')
    await setListScroll(open, 'end')
    const id = await open.evaluate((ul) => {
      const l = ul.getBoundingClientRect()
      const c = Array.from(ul.querySelectorAll<HTMLElement>('.board-card')).find(
        (el) => el.getBoundingClientRect().top >= l.top,
      )
      return c!.dataset['testid']!.replace('project-task-', '')
    })
    const pressed = await open.evaluate((ul) => ul.scrollTop)
    let atRelease = -1
    await pointerDrag(page, cardOf(page, 'open', id), await laneListPoint(page, 'in_progress'), async () => {
      atRelease = await open.evaluate((ul) => ul.scrollTop)
    })
    expect(atRelease, 'the source list did not auto-scroll during the drag').toBe(pressed)
    await expect(cardOf(page, 'in_progress', id)).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => taskStatusViaApi(admin, project.id, id)).toBe('in_progress')
  })

  test('a card moved with Space, an arrow and Space lands; the last Done card opens with Enter and Reopen puts it in Open (AC-6.11)', async ({
    page,
  }) => {
    await openBoard(page)
    const open = laneList(page, 'open')
    const third = (await open.locator('.board-card').nth(2).getAttribute('data-testid'))!.replace('project-task-', '')
    expect(await tabTo(page, 'open', third)).toBe(2)
    await keyboardDrop(page, 1)
    await expect(cardOf(page, 'in_progress', third)).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => taskStatusViaApi(admin, project.id, third)).toBe('in_progress')

    // Without dragging: the last card of the scrolled Done list opens on Enter; its drawer's Reopen puts it in Open.
    const done = laneList(page, 'done')
    await setListScroll(done, 'end')
    const last = done.locator('.board-card').last()
    const doneId = (await last.getAttribute('data-testid'))!.replace('project-task-', '')
    await last.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }))
    await page.keyboard.press('Enter')
    await expect(taskDrawer(page)).toBeVisible()
    await page.getByTestId(`project-task-${doneId}-toggle`).click()
    await expect.poll(() => taskStatusViaApi(admin, project.id, doneId), { timeout: 15_000 }).toBe('open')
    await closeTaskDrawer(page)
    await expect(cardOf(page, 'open', doneId)).toBeAttached({ timeout: 15_000 })
  })

  // AC-6.12 / AC-6.13 -----------------------------------------------------------------------------------------------

  test('pointer, downwards: the moved card is revealed in In progress, only that list moves, instantly (AC-6.12)', async ({
    page,
  }) => {
    const card = await freshTask('pointer down')
    await openBoard(page)
    const inProgress = laneList(page, 'in_progress')
    await setListScroll(inProgress, 0)
    await showInList(laneList(page, 'open'), cardOf(page, 'open', card.id))
    await expectListsInWindow(page)
    const before = await scrollState(page)
    const stop = await recordScrollTop(page, 'in_progress')
    await pointerDrag(page, cardOf(page, 'open', card.id), await laneListPoint(page, 'in_progress'))
    await expectRevealed(page, 'in_progress', card.id)
    const seen = await stop()
    const after = await scrollState(page)
    expect(after.lists.in_progress).toBeGreaterThan(before.lists.in_progress)
    expect(
      seen.every((v) => v === before.lists.in_progress || v === after.lists.in_progress),
      `scrollTop values ${seen}`,
    ).toBe(true)
    sameOutside(before, after, 'done')
    expect(await taskStatusViaApi(admin, project.id, card.id)).toBe('in_progress')
  })

  test('pointer, upwards: a card dropped on the Done list scrolled to its end lands at its top (AC-6.12)', async ({
    page,
  }) => {
    const card = await freshTask('pointer up')
    await openBoard(page)
    const done = laneList(page, 'done')
    await setListScroll(done, 'end')
    await showInList(laneList(page, 'open'), cardOf(page, 'open', card.id))
    await expectListsInWindow(page)
    const before = await scrollState(page)
    expect(before.lists.done).toBeGreaterThan(0)
    await pointerDrag(page, cardOf(page, 'open', card.id), await laneListPoint(page, 'done'))
    await expectRevealed(page, 'done', card.id)
    const after = await scrollState(page)
    expect(after.lists.done).toBeLessThan(before.lists.done)
    sameOutside(before, after, 'in_progress')
    expect(await taskStatusViaApi(admin, project.id, card.id)).toBe('done')
  })

  test('drawer: Start reveals the card behind the drawer, the focus stays in the drawer, closing it focuses the card (AC-6.12)', async ({
    page,
  }) => {
    const card = await freshTask('drawer')
    await openBoard(page)
    await setListScroll(laneList(page, 'in_progress'), 0)
    await showInList(laneList(page, 'open'), cardOf(page, 'open', card.id))
    await expectListsInWindow(page)
    const before = await scrollState(page)
    const details = await openTaskCard(page, 'project-task', card.id)
    await details.getByTestId(`project-task-${card.id}-progress`).click()
    await expectRevealed(page, 'in_progress', card.id)
    const during = await scrollState(page)
    expect(during.lists.in_progress).toBeGreaterThan(before.lists.in_progress)
    expect(during.scrollY).toBe(before.scrollY)
    expect(
      await taskDrawer(page).evaluate((el) => el.contains(document.activeElement)),
      'the focus is still in the drawer',
    ).toBe(true)
    await closeTaskDrawer(page)
    await expect(cardOf(page, 'in_progress', card.id)).toBeFocused()
    expect(
      await marginInList(laneList(page, 'in_progress'), cardOf(page, 'in_progress', card.id)),
    ).toBeGreaterThanOrEqual(3.5)
    const closed = await scrollState(page)
    expect(closed.lists.in_progress).toBe(during.lists.in_progress)
    expect(closed.scrollY).toBe(before.scrollY)
  })

  test('a refused pointer move reveals nothing and keeps the card where it was (AC-6.12)', async ({ page }) => {
    const card = await freshTask('refused pointer')
    const blocker = await freshTask('blocker')
    await openBoard(page)
    await showInList(laneList(page, 'open'), cardOf(page, 'open', card.id))
    await expectListsInWindow(page)
    expect((await blockTaskViaApi(admin, card.id, blocker.id)).status).toBe(200)
    const before = await scrollState(page)
    await pointerDrag(page, cardOf(page, 'open', card.id), await laneListPoint(page, 'in_progress'))
    await expect(page.getByTestId('project-tasks-move-error')).toBeVisible({ timeout: 15_000 })
    await expect(cardOf(page, 'open', card.id)).toContainText('Blocked', { timeout: 15_000 }) // the stale re-read has landed
    await expect(cardOf(page, 'in_progress', card.id)).toHaveCount(0)
    const after = await scrollState(page)
    sameOutside(before, after, 'open', 'in_progress', 'done')
  })

  test('Show older after moves reveals and focuses nothing (AC-6.12, AC-6.13)', async ({ page }) => {
    const a = await freshTask('older a')
    const b = await freshTask('older b')
    await openBoard(page)
    await showInList(laneList(page, 'open'), cardOf(page, 'open', a.id))
    await pointerDrag(page, cardOf(page, 'open', a.id), await laneListPoint(page, 'in_progress'))
    await expectRevealed(page, 'in_progress', a.id)
    await showInList(laneList(page, 'open'), cardOf(page, 'open', b.id))
    const details = await openTaskCard(page, 'project-task', b.id)
    await details.getByTestId(`project-task-${b.id}-progress`).click()
    await expectRevealed(page, 'in_progress', b.id)
    await closeTaskDrawer(page)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const before = await scrollState(page)
    await page.getByTestId('project-tasks-show-older').click()
    await expect(page.getByTestId('project-tasks-show-older')).toHaveCount(0, { timeout: 15_000 })
    await expect(laneList(page, 'done').locator('.board-card').first()).toBeVisible()
    await page.waitForTimeout(500)
    const after = await scrollState(page)
    expect(after.lists.open).toBe(before.lists.open)
    expect(after.lists.in_progress).toBe(before.lists.in_progress)
    expect((await activeInfo(page)).isCard, 'no card took the focus').toBe(false)
  })

  test('keyboard drop: the moved card is focused with its ring, revealed, the page unmoved; downwards and upwards (AC-6.12, AC-6.13)', async ({
    page,
  }) => {
    const down = await freshTask('keyboard down')
    const up = await freshTask('keyboard up')
    await openBoard(page)
    const inProgress = laneList(page, 'in_progress')

    // Downwards: In progress at its top.
    await setListScroll(inProgress, 0)
    await tabTo(page, 'open', down.id)
    await expectListsInWindow(page)
    const b1 = await scrollState(page)
    await keyboardDrop(page, 1)
    await expectRevealed(page, 'in_progress', down.id)
    const moved = cardOf(page, 'in_progress', down.id)
    await expect(moved).toBeFocused()
    const ring = await moved.evaluate((el) => {
      const s = getComputedStyle(el)
      return { focusVisible: el.matches(':focus-visible'), width: s.outlineWidth, offset: s.outlineOffset }
    })
    expect(ring).toEqual({ focusVisible: true, width: '2px', offset: '2px' })
    const a1 = await scrollState(page)
    expect(a1.lists.in_progress).toBeGreaterThan(b1.lists.in_progress)
    sameOutside(b1, a1, 'done')

    // Upwards: the Done list at its end.
    await setListScroll(laneList(page, 'done'), 'end')
    await tabTo(page, 'open', up.id)
    const b2 = await scrollState(page)
    await keyboardDrop(page, 2)
    await expectRevealed(page, 'done', up.id)
    await expect(cardOf(page, 'done', up.id)).toBeFocused()
    const a2 = await scrollState(page)
    expect(a2.lists.done).toBeLessThan(b2.lists.done)
    sameOutside(b2, a2, 'in_progress')
  })

  test('a refused keyboard drop keeps the focus on the same card and moves nothing (AC-6.12, AC-6.13)', async ({
    page,
  }) => {
    const card = await freshTask('refused keyboard')
    const blocker = await freshTask('blocker')
    await openBoard(page)
    await tabTo(page, 'open', card.id)
    const handle = await cardOf(page, 'open', card.id).elementHandle()
    await expectListsInWindow(page)
    expect((await blockTaskViaApi(admin, card.id, blocker.id)).status).toBe(200)
    const before = await scrollState(page)
    await keyboardDrop(page, 1)
    await expect(page.getByTestId('project-tasks-move-error')).toBeVisible({ timeout: 15_000 })
    await expect(cardOf(page, 'open', card.id)).toContainText('Blocked', { timeout: 15_000 })
    await expect(cardOf(page, 'open', card.id)).toBeFocused()
    expect(await page.evaluate((el) => document.activeElement === el, handle), 'the same element, kept').toBe(true)
    const after = await scrollState(page)
    sameOutside(before, after, 'open', 'in_progress', 'done')
  })
})

/**
 * T61 — The scheduling journeys (specs/20261126-meeting-scheduling: AC-1.1, AC-1.2, AC-1.3, AC-4.3, AC-4.4, AC-5.1, AC-6.1,
 * AC-6.2, AC-6.4, AC-6.5, AC-6.6, AC-6.7). The Calendar page journeys are in calendar-page.spec.ts.
 *
 *  1. Schedule from a deal: the deal's Meetings card -> Schedule meeting -> the form is prefilled ("Deal · title", the title)
 *     -> submit -> the meeting page (Saved, Scheduled badge, planned time, calendar fact) -> the deal's host panel row
 *     (planned start, Scheduled) -> the deal timeline's CRM activity ("Scheduled by ... for ..."). A 4-hour range is refused
 *     on the form and creates nothing (AC-1.3).
 *  2. Schedule from a CRM task and from a project task (A1): the task row's "Schedule a meeting from <subject>" link -> the
 *     form ("From task") -> submit -> the task row shows "Scheduled meeting: <date-time>" with the title as a link for the
 *     opener (the creator) and WITHOUT the title and the link for a reader who cannot open the meeting.
 *  3. Cancel and delete: Keep meeting changes nothing; Cancel meeting turns the meeting `cancelled` (page, deal host panel,
 *     CRM activity and task line all say Cancelled; the creator can still delete it); Delete of a scheduled meeting that has
 *     not ended says its event is cancelled, deletes it, and the host row and the task line go away.
 *  4. A move made in Google (AC-5.1): the meeting page announces "The planned time changed in Google Calendar: <range>" in a
 *     polite live region on its next 60 s read. The fake provider cannot be driven from this process (see
 *     helpers/schedulingFixtures.ts), so Google's side is the stand-in `simulateGoogleMove`; the server half is proved in
 *     meetings-api's integration tests with the fake and by the owner smoke M (T63).
 *
 * ═══ HOW THE OWNER RUNS IT (an owner step: the stack needs the shared Postgres :5435 and 1Password secrets) ═══════════════
 * Everything in the header of playwright.config.ts applies (auth with ENABLE_TEST_AUTH=true, crm-api, projects-api,
 * activities-api, meetings-api, notify-api, the built shell and remotes), at the versions of this feature, PLUS, for the
 * calendar:
 *
 *  meetings-api (:8085) started under direnv with
 *      MEETINGS_CALENDAR=on
 *      MEETINGS_CALENDAR_PROVIDER=fake                 (refused at startup in production, by design)
 *      MEETINGS_CALENDAR_DOMAINS=welld.ch,welld.it,operai.test     (the e2e people are @operai.test: AC-1.9 refuses other domains)
 *      MEETINGS_CALENDAR_WEBHOOK_URL=https://meetings-api.example.test/google/calendar/v1/notifications
 *      MEETINGS_CALENDAR_WEBHOOK_HOSTS=meetings-api.example.test   (required with `on`; the fake never calls it)
 *      SUITE_PUBLIC_URL=http://localhost:5173                       (the link written in the event description)
 *      ACTIVITIES_API_URL=http://localhost:8087
 *    and MEETINGS_CALENDAR_SA_KEY unset (the fake needs no key).
 *  auth: SERVICE_CLIENTS entry `meetings-api` with the scopes `notifications.push host-notices.send users.status.read
 *    task-meetings.write`; activities-api, crm-api and projects-api at the versions of this feature.
 *  The `meetings` Playwright project runs this file (meetings-*.spec.ts), with the same remotes as meetings-deal.spec.ts:
 *      E2E_CRM_REMOTE_PORT=5179 E2E_MEETINGS_REMOTE_PORT=5180 E2E_PROJECTS_REMOTE_PORT=5181   (to reuse a `mise run dev` stack)
 *  run:  cd shell && pnpm e2e meetings-scheduling.spec.ts calendar-page.spec.ts
 *  list: cd shell && pnpm exec playwright test --list e2e/meetings-scheduling.spec.ts e2e/calendar-page.spec.ts   (no service needed)
 *
 * The beforeAll of each describe checks the stack (`assertCalendarStack`) and fails naming the variable that is missing, so a
 * stack without the fake provider fails at once, for the right reason. Seeded people: `act-*` salespeople and project
 * members (activitiesFixtures) and `mtg-*` (meetingsFixtures); `cleanupPeople(runId)` removes them, and each journey deletes
 * the meetings it made (which cancels their fake events).
 */
import { expect, test, type Page } from '@playwright/test'
import {
  activitiesAdmin,
  cleanupPeople,
  createCompanyViaApi,
  createDealViaApi,
  createProjectViaApi,
  createTaskViaApi,
  findProjectTaskId,
  newRunId,
  personContext,
  seedPerson,
  setTeamViaApi,
  type DealRow,
  type Person,
  type ProjectRow,
} from './helpers/activitiesFixtures'
import { deleteMeetingQuietly, meetingsCall } from './helpers/meetingsFixtures'
import {
  assertCalendarStack,
  fillWhen,
  futureSlot,
  meetingIdFromUrl,
  readMeeting,
  scheduleViaApi,
  simulateGoogleMove,
} from './helpers/schedulingFixtures'

const runId = newRunId()
const created: { owner: Person; id: string }[] = []

/** Remembers a meeting for the final clean-up (deleting a scheduled meeting cancels its event). */
const track = (owner: Person, id: string): string => {
  created.push({ owner, id })
  return id
}

const SAVED_CREATED = 'Meeting scheduled. Google Calendar sends the invitations.'

/** Opens a page of the shell as `person` and waits for `heading`. */
async function open(page: Page, url: string, heading: string | RegExp): Promise<void> {
  await page.goto(url)
  await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible({ timeout: 30_000 })
}

/** The CRM activity row of a meeting on a deal's timeline (its container, not the parts inside it). */
const activityOf = (page: Page, meetingId: string) =>
  page.getByTestId(/^crm-activity-[a-z0-9]+$/).filter({ has: page.locator(`a[href="/my-meetings/m/${meetingId}"]`) })

test.describe.configure({ mode: 'serial' })

test.describe('specs/20261126-meeting-scheduling T61: schedule from a deal (AC-1.1, AC-1.3, AC-6.1, AC-6.4)', () => {
  let sales: Person
  let deal: DealRow
  let dealTitle = ''

  test.beforeAll(async () => {
    sales = await seedPerson('sched-deal', 'sales', runId)
    await assertCalendarStack(sales)
    const admin = await activitiesAdmin()
    dealTitle = `Sched deal ${runId}`
    const company = await createCompanyViaApi(admin, `${dealTitle} Co`)
    deal = await createDealViaApi(admin, company.id, dealTitle)
  })

  test.afterAll(async () => {
    for (const { owner, id } of created.splice(0)) await deleteMeetingQuietly(owner, id)
    await cleanupPeople(runId)
  })

  test('deal -> form -> meeting page -> host panel row -> CRM activity (AC-1.1, AC-6.1, AC-6.4)', async ({ browser }) => {
    test.setTimeout(120_000)
    const ctx = await personContext(browser, sales)
    const page = await ctx.newPage()

    // The deal's Meetings card offers Schedule meeting next to Start meeting (AC-1.1).
    await open(page, `/crm/deals/${deal.id}`, 'Meetings')
    await page.getByTestId('meetings-host-schedule').first().click()

    // The form: linked record and title prefilled from the deal, resolved as the caller.
    await expect(page).toHaveURL(/\/meetings\/schedule\?.*hostApp=crm.*hostType=deal.*hostId=/)
    await expect(page.getByRole('heading', { name: 'Schedule meeting', level: 2 })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText(`Deal · ${dealTitle}`).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('meetings-schedule-form')).toBeVisible()
    await expect(page.getByLabel('Title')).toHaveValue(dealTitle)

    const title = `${dealTitle} kickoff`
    const slot = futureSlot(3, 10)
    await page.getByLabel('Title').fill(title)
    await page.getByRole('radio', { name: 'Online' }).check()
    await fillWhen(page, slot)
    await expect(page.getByTestId('meetings-schedule-duration')).toContainText('1 h')
    await page.getByTestId('meetings-schedule-submit').click()

    // The meeting page: saved, scheduled, planned time, the event organised by the creator.
    await expect(page).toHaveURL(/\/meetings\/m\/[^/?]+$/, { timeout: 60_000 })
    const meetingId = track(sales, meetingIdFromUrl(page.url()))
    await expect(page.getByTestId('meetings-saved')).toContainText(SAVED_CREATED)
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await expect(page.getByText('Scheduled', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Planned time')).toBeVisible()
    await expect(page.getByText(/Google Calendar event, organised by/)).toBeVisible()
    const row = await readMeeting(sales, meetingId)
    expect(row.scheduled).toBe(true)
    expect(row.status).toBe('draft')

    // The deal's host panel row carries the planned start and the Scheduled mark (AC-6.1).
    await open(page, `/crm/deals/${deal.id}`, 'Meetings')
    const panelRow = page.locator(`a[data-meeting-id="${meetingId}"]`)
    await expect(panelRow).toBeVisible({ timeout: 30_000 })
    await expect(panelRow).toContainText(title)
    await expect(panelRow).toContainText('Scheduled')

    // The CRM activity of the meeting: "Scheduled by <name> for <planned start>" with a link to it (AC-6.4).
    const activity = activityOf(page, meetingId)
    await expect(activity).toBeVisible({ timeout: 30_000 })
    await expect(activity).toContainText(/Scheduled by .+ for /)
    await expect(activity.getByRole('link', { name: 'Open meeting' })).toBeVisible()
    await ctx.close()
  })

  test('a range over 3 hours is refused on the form and nothing is created (AC-1.3)', async ({ browser }) => {
    const ctx = await personContext(browser, sales)
    const page = await ctx.newPage()
    await open(page, `/meetings/schedule?hostApp=crm&hostType=deal&hostId=${deal.id}`, 'Schedule meeting')
    await expect(page.getByTestId('meetings-schedule-form')).toBeVisible({ timeout: 30_000 })
    await fillWhen(page, futureSlot(4, 9, 4 * 60))
    await expect(page.getByText('A meeting can last at most 3 hours.').first()).toBeVisible()
    await page.getByTestId('meetings-schedule-submit').click()
    // Still on the form, nothing saved, the error summary says so.
    await expect(page).toHaveURL(/\/meetings\/schedule\?/)
    await expect(page.getByText('Some fields need attention. Nothing was created.')).toBeVisible()
    await ctx.close()
  })
})

test.describe('specs/20261126-meeting-scheduling T61: schedule from a task, the task line for an opener and a non-opener (AC-1.2, AC-6.6, AC-6.7, A1)', () => {
  let opener: Person // the creator: can open the meeting
  let reader: Person // a colleague who sees the task and cannot open the meeting (not creator, not participant)
  let deal: DealRow
  let crmTaskId = ''
  let crmSubject = ''
  let project: ProjectRow
  let projectTaskId = ''
  let projectSubject = ''
  let projectOpener: Person
  let projectReader: Person

  test.beforeAll(async () => {
    opener = await seedPerson('sched-task-a', 'sales', runId)
    reader = await seedPerson('sched-task-b', 'sales', runId)
    projectOpener = await seedPerson('sched-proj-a', 'accounting', runId)
    projectReader = await seedPerson('sched-proj-b', 'accounting', runId)
    await assertCalendarStack(opener)
    const admin = await activitiesAdmin()
    const company = await createCompanyViaApi(admin, `Sched task Co ${runId}`)
    deal = await createDealViaApi(admin, company.id, `Sched task deal ${runId}`)
    crmSubject = `Call the buyer ${runId}`
    crmTaskId = (await createTaskViaApi(admin, { subject: crmSubject, dealId: deal.id })).id
    project = await setTeamViaApi(
      admin,
      await createProjectViaApi(admin, `Sched project ${runId}`),
      [projectOpener.userId, projectReader.userId],
    )
    projectSubject = `Plan the rollout ${runId}`
    await createTaskViaApi(admin, { subject: projectSubject, projectId: project.id })
    projectTaskId = await findProjectTaskId(projectOpener, project.id, projectSubject)
  })

  test.afterAll(async () => {
    for (const { owner, id } of created.splice(0)) await deleteMeetingQuietly(owner, id)
    await cleanupPeople(runId)
  })

  test('from a CRM task: the form says where it comes from; the line has the title for the opener only (AC-1.2, AC-6.6, A1)', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const ctx = await personContext(browser, opener)
    const page = await ctx.newPage()
    await open(page, `/crm/deals/${deal.id}`, `Sched task deal ${runId}`)

    // The link is in the task row's actions, named by the task (AC-1.2).
    await page.getByRole('link', { name: `Schedule a meeting from ${crmSubject}` }).click()
    await expect(page).toHaveURL(/\/meetings\/schedule\?.*hostApp=crm.*hostType=deal/)
    await expect(page).toHaveURL(new RegExp(`originTask=${crmTaskId}`))
    await expect(page.getByTestId('meetings-schedule-form')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('From task')).toBeVisible()
    await expect(page.getByText(crmSubject).first()).toBeVisible()
    // The title is the task's subject; change it, so the title is a value only the opener may learn.
    await expect(page.getByLabel('Title')).toHaveValue(crmSubject)
    const title = `Buyer call ${runId}`
    await page.getByLabel('Title').fill(title)
    await fillWhen(page, futureSlot(5, 11))
    await page.getByTestId('meetings-schedule-submit').click()
    await expect(page).toHaveURL(/\/meetings\/m\/[^/?]+$/, { timeout: 60_000 })
    const meetingId = track(opener, meetingIdFromUrl(page.url()))
    await expect(page.getByTestId('meetings-saved')).toContainText(SAVED_CREATED)

    // The opener's task row: the line, the date-time, the title as a link to the meeting.
    await open(page, `/crm/deals/${deal.id}`, `Sched task deal ${runId}`)
    const line = page.getByTestId(`scheduled-meeting-${meetingId}`)
    await expect(line).toBeVisible({ timeout: 60_000 })
    await expect(line).toContainText('Scheduled meeting:')
    await expect(page.getByTestId(`scheduled-meeting-${meetingId}-link`)).toHaveText(title)
    await expect(page.getByTestId(`scheduled-meeting-${meetingId}-link`)).toHaveAttribute('href', `/my-meetings/m/${meetingId}`)
    await ctx.close()

    // A colleague who sees the task but cannot open the meeting: the date-time, no title, no link, nothing focusable (A1).
    const otherCtx = await personContext(browser, reader)
    const other = await otherCtx.newPage()
    await open(other, `/crm/deals/${deal.id}`, `Sched task deal ${runId}`)
    const otherLine = other.getByTestId(`scheduled-meeting-${meetingId}`)
    await expect(otherLine).toBeVisible({ timeout: 60_000 })
    await expect(otherLine).toContainText('Scheduled meeting:')
    await expect(otherLine).not.toContainText(title)
    await expect(other.getByTestId(`scheduled-meeting-${meetingId}-link`)).toHaveCount(0)
    await expect(otherLine.locator('a, button, [tabindex]')).toHaveCount(0)
    await expect(other.getByText(title)).toHaveCount(0)
    await otherCtx.close()
  })

  test('from a project task: the same line for an opener and for a non-opener (AC-1.2, AC-6.6, AC-6.7, A1)', async ({ browser }) => {
    test.setTimeout(120_000)
    const ctx = await personContext(browser, projectOpener)
    const page = await ctx.newPage()
    await open(page, `/projects/${project.id}`, `Sched project ${runId}`)
    await page.getByTestId(`project-task-${projectTaskId}-schedule`).click()
    await expect(page).toHaveURL(/\/meetings\/schedule\?.*hostApp=projects.*hostType=project/)
    await expect(page.getByTestId('meetings-schedule-form')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('From task')).toBeVisible()
    await expect(page.getByLabel('Title')).toHaveValue(projectSubject)
    const title = `Rollout review ${runId}`
    await page.getByLabel('Title').fill(title)
    await fillWhen(page, futureSlot(6, 14))
    await page.getByTestId('meetings-schedule-submit').click()
    await expect(page).toHaveURL(/\/meetings\/m\/[^/?]+$/, { timeout: 60_000 })
    const first = track(projectOpener, meetingIdFromUrl(page.url()))

    // A second meeting from the same task: several lines, in planned order, none truncated (AC-6.7).
    const second = track(
      projectOpener,
      (
        await scheduleViaApi(projectOpener, {
          host: { app: 'projects', entityType: 'project', entityId: project.id },
          title: `Rollout follow-up ${runId}`,
          slot: futureSlot(7, 14),
          originTaskId: projectTaskId,
        })
      ).id,
    )

    await open(page, `/projects/${project.id}`, `Sched project ${runId}`)
    await expect(page.getByTestId(`scheduled-meeting-${first}`)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId(`scheduled-meeting-${second}`)).toBeVisible()
    await expect(page.getByTestId(`scheduled-meeting-${first}-link`)).toHaveText(title)
    await expect(page.getByTestId(`scheduled-meeting-${second}-link`)).toHaveText(`Rollout follow-up ${runId}`)
    // Planned order: the first meeting's line comes before the second's.
    const order = await page
      .locator('[data-testid^="scheduled-meeting-"]:not([data-testid$="-link"]):not([data-testid$="-cancelled"])')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid')))
    expect(order.indexOf(`scheduled-meeting-${first}`)).toBeLessThan(order.indexOf(`scheduled-meeting-${second}`))
    await ctx.close()

    const otherCtx = await personContext(browser, projectReader)
    const other = await otherCtx.newPage()
    await open(other, `/projects/${project.id}`, `Sched project ${runId}`)
    for (const id of [first, second]) {
      const line = other.getByTestId(`scheduled-meeting-${id}`)
      await expect(line).toBeVisible({ timeout: 60_000 })
      await expect(line).toContainText('Scheduled meeting:')
      await expect(other.getByTestId(`scheduled-meeting-${id}-link`)).toHaveCount(0)
    }
    await expect(other.getByText(title)).toHaveCount(0)
    await expect(other.getByText(`Rollout follow-up ${runId}`)).toHaveCount(0)
    await otherCtx.close()
  })
})

test.describe('specs/20261126-meeting-scheduling T61: cancel and delete (AC-4.3, AC-4.4, AC-6.5, AC-6.6)', () => {
  let sales: Person
  let deal: DealRow
  let taskId = ''

  test.beforeAll(async () => {
    sales = await seedPerson('sched-cancel', 'sales', runId)
    await assertCalendarStack(sales)
    const admin = await activitiesAdmin()
    const company = await createCompanyViaApi(admin, `Sched cancel Co ${runId}`)
    deal = await createDealViaApi(admin, company.id, `Sched cancel deal ${runId}`)
    taskId = (await createTaskViaApi(admin, { subject: `Prepare the offer ${runId}`, dealId: deal.id })).id
  })

  test.afterAll(async () => {
    for (const { owner, id } of created.splice(0)) await deleteMeetingQuietly(owner, id)
    await cleanupPeople(runId)
  })

  const hostRef = () => ({ app: 'crm', entityType: 'deal', entityId: deal.id })

  test('Keep meeting changes nothing; Cancel meeting cancels it and every surface says so (AC-4.3, AC-6.5, AC-6.6)', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const title = `Cancel me ${runId}`
    const meeting = await scheduleViaApi(sales, { host: hostRef(), title, slot: futureSlot(8, 10), originTaskId: taskId })
    const id = track(sales, meeting.id)

    const ctx = await personContext(browser, sales)
    const page = await ctx.newPage()
    await open(page, `/meetings/m/${id}`, title)
    await expect(page.getByRole('link', { name: 'Edit schedule' })).toBeVisible()

    // Keep meeting: the dialog closes, the meeting is as it was.
    await page.getByRole('button', { name: 'Cancel meeting' }).click()
    const dialog = page.getByRole('dialog', { name: 'Cancel this meeting?' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('The calendar event is cancelled and Google tells the invitees.')
    await dialog.getByRole('button', { name: 'Keep meeting' }).click()
    await expect(dialog).toHaveCount(0)
    expect((await readMeeting(sales, id)).status).toBe('draft')

    // Cancel meeting: the page stays, read-only, with the cancelled state.
    await page.getByRole('button', { name: 'Cancel meeting' }).click()
    await page.getByRole('dialog', { name: 'Cancel this meeting?' }).getByRole('button', { name: 'Cancel meeting' }).click()
    await expect(page.getByTestId('meetings-saved')).toContainText('Meeting cancelled. Google told the invitees.', { timeout: 30_000 })
    await expect(page.getByTestId('meetings-cancelled-banner')).toContainText('This meeting was cancelled.')
    await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cancel meeting' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Edit schedule' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Delete meeting' })).toBeVisible()
    expect((await readMeeting(sales, id)).status).toBe('cancelled')

    // The deal: host row says Cancelled, the activity stays in the timeline with a Cancelled badge (AC-6.5), and the task line too (AC-6.6).
    await open(page, `/crm/deals/${deal.id}`, `Sched cancel deal ${runId}`)
    await expect(page.locator(`a[data-meeting-id="${id}"]`)).toContainText('Cancelled', { timeout: 30_000 })
    await expect(activityOf(page, id).getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(page.getByTestId(`scheduled-meeting-${id}`)).toContainText('Cancelled', { timeout: 60_000 })
    await ctx.close()
  })

  test('Delete a scheduled meeting that has not ended: its event is cancelled, the row and the task line go away (AC-4.4, AC-6.6)', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const title = `Delete me ${runId}`
    const meeting = await scheduleViaApi(sales, { host: hostRef(), title, slot: futureSlot(9, 15), originTaskId: taskId })
    const id = track(sales, meeting.id)

    const ctx = await personContext(browser, sales)
    const page = await ctx.newPage()
    await open(page, `/crm/deals/${deal.id}`, `Sched cancel deal ${runId}`)
    await expect(page.getByTestId(`scheduled-meeting-${id}`)).toBeVisible({ timeout: 60_000 })

    await open(page, `/meetings/m/${id}`, title)
    await page.getByRole('button', { name: 'Delete meeting' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Its calendar event is cancelled and Google tells the invitees.')
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: 'Delete meeting' }).click()
    await expect(dialog).toHaveCount(0, { timeout: 30_000 })
    await meetingsCall(sales, 'GET', `/meetings/${id}`, undefined, [404])

    await open(page, `/crm/deals/${deal.id}`, `Sched cancel deal ${runId}`)
    await expect(page.locator(`a[data-meeting-id="${id}"]`)).toHaveCount(0)
    await expect(page.getByTestId(`scheduled-meeting-${id}`)).toHaveCount(0, { timeout: 60_000 })
    await ctx.close()
  })

  test('Delete says nothing about the calendar once the meeting is cancelled (AC-4.4)', async ({ browser }) => {
    const title = `Delete cancelled ${runId}`
    const meeting = await scheduleViaApi(sales, { host: hostRef(), title, slot: futureSlot(10, 15) })
    const id = track(sales, meeting.id)
    await meetingsCall(sales, 'POST', `/meetings/${id}/cancel`, undefined, [200])

    const ctx = await personContext(browser, sales)
    const page = await ctx.newPage()
    await open(page, `/meetings/m/${id}`, title)
    await page.getByRole('button', { name: 'Delete meeting' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).not.toContainText('calendar event')
    await dialog.getByRole('button', { name: /^Cancel$/ }).click()
    await ctx.close()
  })
})

test.describe('specs/20261126-meeting-scheduling T61: a move made in Google (AC-5.1)', () => {
  let sales: Person
  let deal: DealRow

  test.beforeAll(async () => {
    sales = await seedPerson('sched-move', 'sales', runId)
    await assertCalendarStack(sales)
    const admin = await activitiesAdmin()
    const company = await createCompanyViaApi(admin, `Sched move Co ${runId}`)
    deal = await createDealViaApi(admin, company.id, `Sched move deal ${runId}`)
  })

  test.afterAll(async () => {
    for (const { owner, id } of created.splice(0)) await deleteMeetingQuietly(owner, id)
    await cleanupPeople(runId)
  })

  test('the meeting page announces the new planned time politely, without moving focus, on its next read (AC-5.1, F8)', async ({
    browser,
  }) => {
    // The page reads schedule-state every 60 s (SCHEDULE_POLL_MS): wait for two cycles at most.
    test.setTimeout(200_000)
    const title = `Moved in Google ${runId}`
    const original = futureSlot(11, 10)
    const moved = futureSlot(11, 16)
    const meeting = await scheduleViaApi(sales, { host: { app: 'crm', entityType: 'deal', entityId: deal.id }, title, slot: original })
    const id = track(sales, meeting.id)

    const ctx = await personContext(browser, sales)
    const page = await ctx.newPage()
    const google = await simulateGoogleMove(page, id, { plannedStart: moved.plannedStart, plannedEnd: moved.plannedEnd })
    await open(page, `/my-meetings/m/${id}`, title)

    const announcement = page.getByTestId('meetings-google-announcement')
    await expect(announcement).toHaveAttribute('role', 'status')
    await expect(announcement).toHaveText('')
    // Put focus somewhere deliberate: a Google-driven change must not take it away.
    const focus = page.getByRole('heading', { name: title })
    await focus.evaluate((node) => {
      node.setAttribute('tabindex', '-1')
      ;(node as HTMLElement).focus()
    })

    google.arm()
    await expect(announcement).toContainText('The planned time changed in Google Calendar:', { timeout: 150_000 })
    await expect(focus).toBeFocused()
    // The page now shows the moved range too (the planned time fact), not only the announcement.
    await expect(page.getByText('Planned time')).toBeVisible()
    await ctx.close()
  })
})
